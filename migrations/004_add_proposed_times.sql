-- Add proposed times column to appointments table.
-- (An earlier version rebuilt the whole table on every boot and wiped proposed_times.)
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS proposed_times TEXT;
