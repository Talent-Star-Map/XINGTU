-- No job text, personal data or message content in the receipt.
CREATE TABLE IF NOT EXISTS job_save_receipts (
    enterprise_id INT NOT NULL,
    request_id VARCHAR(32) NOT NULL,
    job_id INT NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    saved_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (enterprise_id, request_id),
    FOREIGN KEY (enterprise_id) REFERENCES enterprises(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
