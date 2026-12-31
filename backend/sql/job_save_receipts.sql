-- No job text, personal data or message content in the receipt.
CREATE TABLE IF NOT EXISTS job_save_receipts (
    enterprise_id INT NOT NULL COMMENT '提交保存请求的企业 ID',
    request_id VARCHAR(32) NOT NULL COMMENT '企业内唯一的保存请求标识，重试时保持不变',
    job_id INT NOT NULL COMMENT '本次创建或更新的岗位 ID，删除岗位后保留回执',
    request_hash VARCHAR(64) NOT NULL COMMENT '请求内容摘要，用于识别同一标识下的不同内容',
    saved_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '首次保存时间',
    PRIMARY KEY (enterprise_id, request_id),
    FOREIGN KEY (enterprise_id) REFERENCES enterprises(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业新建或编辑岗位的防重复保存回执';
