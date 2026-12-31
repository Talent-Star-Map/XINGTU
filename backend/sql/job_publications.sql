-- Visibility is opt-in. Do not backfill existing enterprise jobs.
CREATE TABLE IF NOT EXISTS job_publications (
    job_id INT PRIMARY KEY COMMENT '企业自建岗位 ID，每个岗位最多一条展示记录',
    submission_id VARCHAR(32) NOT NULL COMMENT '发布时通过审核的企业认证批次',
    reference VARCHAR(32) NOT NULL UNIQUE COMMENT '本次展示的公开标识，再次发布时更新',
    published_at DATETIME NOT NULL COMMENT '本次公开展示时间（UTC）',
    content_version VARCHAR(64) NOT NULL COMMENT '岗位内容与公开标识的版本摘要，用于核对当前展示内容',
    INDEX ix_job_publications_published_at (published_at),
    FOREIGN KEY (job_id) REFERENCES enterprise_jobs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='认证企业主动公开的岗位';
