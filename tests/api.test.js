/**
 * API and security tests. They need a throwaway PostgreSQL database:
 *   TEST_DATABASE_URL=postgresql://user@localhost:5432/adria_test npm test
 * The database is wiped (all tables dropped) before the run.
 */
const request = require('supertest');

const TEST_DB = process.env.TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;

if (!TEST_DB) {
    // eslint-disable-next-line no-console
    console.warn('TEST_DATABASE_URL not set: skipping API tests.');
}

let app, pool;
const ADMIN_PASSWORD = 'Test-Admin-Password-123';

beforeAll(async () => {
    if (!TEST_DB) return;
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = TEST_DB;
    process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
    process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;
    process.env.SESSION_SECRET = 'test-secret';

    const { Pool } = require('pg');
    const wipe = new Pool({ connectionString: TEST_DB, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false } });
    await wipe.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await wipe.end();

    const server = require('../server');
    app = server.app;
    pool = server.pool;
    await server.ready;

    const tomorrow = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await pool.query('INSERT INTO availability_overrides (date, slots, is_enabled) VALUES ($1, $2, 1)', [tomorrow, JSON.stringify(['9:00 AM', '1:00 PM'])]);
    global.OPEN_DATE = tomorrow;
});

afterAll(async () => {
    if (pool) await pool.end();
});

async function loginAgent(username, password) {
    const agent = request.agent(app);
    const res = await agent.post('/api/login').send({ username, password });
    expect(res.statusCode).toBe(200);
    return agent;
}

describeDb('basics', () => {
    it('health check', async () => {
        const res = await request(app).get('/health');
        expect(res.statusCode).toBe(200);
        expect(res.body.status).toBe('OK');
    });

    it('rejects bad logins', async () => {
        expect((await request(app).post('/api/login').send({ username: 'admin' })).statusCode).toBe(400);
        expect((await request(app).post('/api/login').send({ username: 'admin', password: 'adria2025' })).statusCode).toBe(401);
    });

    it('admin password follows ADMIN_PASSWORD', async () => {
        const res = await request(app).post('/api/login').send({ username: 'admin', password: ADMIN_PASSWORD });
        expect(res.statusCode).toBe(200);
        expect(res.body.role).toBe('admin');
    });

    it('sends newsletter signups to Flodesk', async () => {
        const res = await request(app).post('/api/newsletter').send({ email: 'a@example.com' });
        expect(res.statusCode).toBe(410);
        expect(res.body.signupUrl).toMatch(/myflodesk\.com/);
        expect((await request(app).get('/confirm-newsletter?token=x&email=y')).headers.location).toMatch(/myflodesk\.com/);
    });
});

describeDb('static files', () => {
    it.each(['/server.js', '/package.json', '/adria_cross.db', '/sessions.db', '/combined.log', '/logs/combined.log',
        '/cookies.txt', '/render.yaml', '/Dockerfile', '/.env', '/migrations/001_initial_schema.sql', '/node_modules/express/package.json'])(
        'does not serve %s', async (p) => {
            expect((await request(app).get(p)).statusCode).toBe(404);
        });

    it.each(['/', '/index.html', '/contact.html', '/blog.html', '/css/landing.min.css', '/robots.txt', '/sitemap.xml', '/search.json'])(
        'serves %s', async (p) => {
            expect((await request(app).get(p)).statusCode).toBe(200);
        });

    it('serves the 404 page for missing pages and JSON for missing APIs', async () => {
        const page = await request(app).get('/no-such-page');
        expect(page.statusCode).toBe(404);
        expect(page.headers['content-type']).toMatch(/html/);
        const api = await request(app).get('/api/no-such-endpoint');
        expect(api.statusCode).toBe(404);
        expect(api.headers['content-type']).toMatch(/json/);
    });

    it('redirects old blog URLs', async () => {
        expect((await request(app).get('/blog/')).headers.location).toBe('/blog.html');
        expect((await request(app).get('/blog/posts/mixing-patterns-like-a-pro.html')).headers.location).toBe('/blog/mixing-patterns-like-a-pro.html');
    });

    it('does not expose debug endpoints', async () => {
        expect((await request(app).get('/api/debug/strategies')).statusCode).toBe(404);
        expect((await request(app).get('/auth/api/auth/diagnostic')).statusCode).toBe(404);
    });
});

describeDb('authorization', () => {
    let client;
    beforeAll(async () => {
        const reg = await request(app).post('/api/register').send({
            username: 'testclient', email: 'client@example.com', password: 'secret123', tosAcceptedAt: new Date().toISOString()
        });
        expect(reg.statusCode).toBe(201);
        client = await loginAgent('client@example.com', 'secret123');
    });

    it.each(['/api/intake', '/api/appointments', '/api/availability', '/api/availability-overrides', '/api/blog', '/api/invoices'])(
        'client cannot read %s', async (p) => {
            expect((await client.get(p)).statusCode).toBe(403);
            expect((await request(app).get(p)).statusCode).toBe(401);
        });

    it('client cannot publish or delete posts', async () => {
        expect((await client.post('/api/blog').send({ title: 'Hacked post', summary: 'A summary text', content: '<p>x</p>' })).statusCode).toBe(403);
        expect((await client.delete('/api/blog/mixing-patterns-like-a-pro')).statusCode).toBe(403);
    });

    it('blocks path traversal even for the admin', async () => {
        const admin = await loginAgent('admin', ADMIN_PASSWORD);
        expect((await admin.delete('/api/blog/..%2Findex')).statusCode).toBe(404);
        expect((await request(app).get('/index.html')).statusCode).toBe(200);
    });

    it('client can read and update their own profile', async () => {
        expect((await client.put('/api/user/profile').send({ displayName: 'Jane' })).statusCode).toBe(200);
        const me = await client.get('/api/user/profile');
        expect(me.body.displayName).toBe('Jane');
    });
});

describeDb('booking', () => {
    it('only accepts open slots and blocks double booking', async () => {
        const base = { name: 'Test Client', email: 't@example.com', service: 'consultation' };
        const closed = await request(app).post('/api/appointments').send({ ...base, date: '2030-01-01', time: '9:00 AM' });
        expect(closed.statusCode).toBe(409);
        expect(closed.body.code).toBe('message_required');
        const ok = await request(app).post('/api/appointments').send({ ...base, date: global.OPEN_DATE, time: '9:00 AM' });
        expect(ok.statusCode).toBe(201);
        expect(ok.body.message).toMatch(/received/);
        expect((await request(app).post('/api/appointments').send({ ...base, date: global.OPEN_DATE, time: '9:00 AM' })).statusCode).toBe(409);
        const slots = await request(app).get(`/api/available-slots?date=${global.OPEN_DATE}`);
        expect(slots.body).toEqual(['1:00 PM']);
    });

    it('accepts a request for a date that is not open when a message is included', async () => {
        const base = { name: 'Date Requester', email: 'r@example.com', service: 'closet-edit', date: '2030-02-01' };
        const res = await request(app).post('/api/appointments').send({ ...base, time: '', message: 'Any morning that week works for me.' });
        expect(res.statusCode).toBe(201);
        expect(res.body.status).toBe('requested');
        const past = await request(app).post('/api/appointments').send({ ...base, date: '2020-01-01', message: 'Any morning that week works for me.' });
        expect(past.statusCode).toBe(400);
        const row = await pool.query("SELECT time, status FROM appointments WHERE email = 'r@example.com'");
        expect(row.rows).toEqual([{ time: 'Any time', status: 'requested' }]);
    });

    it('lists available dates', async () => {
        const res = await request(app).get('/api/available-dates');
        expect(res.body).toEqual([{ date: global.OPEN_DATE, slots: ['1:00 PM'] }]);
    });
});

describeDb('blog', () => {
    it('admin can publish, edit and delete; posts are escaped', async () => {
        const admin = await loginAgent('admin', ADMIN_PASSWORD);
        const created = await admin.post('/api/blog').send({ title: 'Spring <Edit>', summary: 'Spring wardrobe refresh ideas.', content: '<p>Body</p>' });
        expect(created.statusCode).toBe(201);
        const page = await request(app).get('/blog/spring-edit.html');
        expect(page.statusCode).toBe(200);
        expect(page.text).toContain('<h1>Spring &lt;Edit&gt;</h1>');
        expect(page.text).toContain('myflodesk.com');
        expect((await request(app).get('/blog.html')).text).toContain('blog/spring-edit.html');

        expect((await admin.delete('/api/blog/mixing-patterns-like-a-pro')).statusCode).toBe(200);
        expect((await request(app).get('/blog/mixing-patterns-like-a-pro.html')).statusCode).toBe(404);
        expect((await request(app).get('/blog.html')).text).not.toContain('blog/mixing-patterns-like-a-pro.html');
    });
});

describeDb('payments', () => {
    it('webhook rejects unsigned requests', async () => {
        const res = await request(app).post('/api/square/webhook').send({ type: 'payment.updated' });
        expect([401, 503]).toContain(res.statusCode);
    });
});
