-- Network printers the print computer found on its own (anything answering on port 9100
-- in its local network), offered in the printer form so nobody has to type an IP.
ALTER TABLE bluebar.print_agent ADD COLUMN network_printers text[] NOT NULL DEFAULT '{}';
-- A "probe": a test slip for a found printer that isn't added yet, so the manager can
-- see which physical printer it is. It has no printer row: the address is in ref.
ALTER TABLE bluebar.print_jobs ALTER COLUMN printer_id DROP NOT NULL;
ALTER TABLE bluebar.print_jobs DROP CONSTRAINT print_jobs_kind_check;
ALTER TABLE bluebar.print_jobs ADD CONSTRAINT print_jobs_kind_check
  CHECK (kind IN ('ticket', 'cancel', 'invoice', 'test', 'shift', 'moved', 'bill', 'probe'));
