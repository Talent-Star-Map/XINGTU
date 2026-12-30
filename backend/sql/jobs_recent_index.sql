-- Optional on MySQL 8. Apply manually only after review on the target schema.
-- Check SHOW INDEX FROM jobs for a matching existing index first. Measure
-- import cost and free space on a copy. Restart API workers after installation.
-- LOCK=NONE avoids silently falling back to an offline table rebuild.
ALTER TABLE jobs
    ADD INDEX ix_jobs_market_recent
        (data_type, crawl_time DESC, id, source, city, area, salary_min, salary_max),
    ALGORITHM=INPLACE, LOCK=NONE;
