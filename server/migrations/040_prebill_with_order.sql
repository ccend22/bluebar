-- Bars where the bill goes to the table with the order: each round sent prints the
-- table's pre-bill (non-fiscal, no payment method yet) on this receipt printer.
ALTER TABLE bluebar.printers ADD COLUMN prebill boolean NOT NULL DEFAULT false;
