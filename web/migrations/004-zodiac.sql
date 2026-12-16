-- Keep avatar for clients with the original six choices.
ALTER TABLE yz_profile ADD COLUMN IF NOT EXISTS zodiac smallint CHECK (zodiac BETWEEN 0 AND 11);
