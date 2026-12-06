const winston = require('winston');

// Production logs go to stdout only (Render collects them). Log files are written
// only in development, into logs/, which is never served.
const transports = [
    new winston.transports.Console({
        format: process.env.NODE_ENV === 'production'
            ? winston.format.simple()
            : winston.format.combine(winston.format.colorize(), winston.format.simple()),
    }),
];

if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
    transports.push(
        new winston.transports.File({ filename: 'logs/error.log', level: 'error' }),
        new winston.transports.File({ filename: 'logs/combined.log' })
    );
}

const logger = winston.createLogger({
    level: process.env.LOG_LEVEL || 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
    ),
    transports,
});

module.exports = logger;
