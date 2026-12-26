-- Spoken phrases are now kept for good, so that each one is only paid for once.
-- Remove the function that deleted them after 24 hours.
DROP FUNCTION IF EXISTS cleanup_tts_cache();
