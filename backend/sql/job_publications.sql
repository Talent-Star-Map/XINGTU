-- Visibility is opt-in. Do not backfill existing enterprise jobs.
CREATE TABLE IF NOT EXISTS job_publications (
    job_id INT PRIMARY KEY,
    submission_id VARCHAR(32) NOT NULL,
    reference VARCHAR(32) NOT NULL UNIQUE,
    published_at DATETIME NOT NULL,
    content_version VARCHAR(64) NOT NULL,
    INDEX ix_job_publications_published_at (published_at),
    FOREIGN KEY (job_id) REFERENCES enterprise_jobs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
