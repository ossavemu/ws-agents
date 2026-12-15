-- Direct businesses that existed before trials: give them the full trial from today.
-- Repeats the fill in 0002 for databases that applied 0002 before it had it.
UPDATE `businesses` SET `trial_ends_at` = (unixepoch() * 1000) + 7 * 86400000 WHERE `status` = 'trial' AND `trial_ends_at` IS NULL AND `franchise_id` IS NULL;
