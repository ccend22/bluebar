-- The manager can look at a waiter's PIN (Kamarierët → "Shfaq"). The hash still signs in;
-- this is the PIN sealed with the server's key (secretBox.js), useless without it.
-- PINs set before this exist only as a hash: they show again after the next PIN change.
ALTER TABLE bluebar.accounts ADD COLUMN pin_cipher text;
