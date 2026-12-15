-- Sổ quỹ Misa: đẩy tiền thu của khách (giao dịch SePay "Hoàn thành" + phiếu thu
-- chuyển khoản nhập tay) sang MISA AMIS thành chứng từ Thu tiền gửi.
-- Chạy trên DB trước khi deploy backend nhánh feature/misa-so-quy.

ALTER TABLE customers ADD COLUMN IF NOT EXISTS "misaAccountObjectId" VARCHAR(36);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS "misaAccountObjectCode" VARCHAR(50);

ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS misa_bank_account_map_id INTEGER;

CREATE TABLE IF NOT EXISTS misa_bank_accounts (
  id SERIAL PRIMARY KEY,
  bank_account_id VARCHAR(36) NOT NULL UNIQUE,
  bank_account_number VARCHAR(50) NOT NULL,
  bank_name VARCHAR(255),
  bank_branch_name VARCHAR(255),
  account_holder VARCHAR(255),
  inactive BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS misa_bank_accounts_bank_account_number_idx
  ON misa_bank_accounts (bank_account_number);

CREATE TABLE IF NOT EXISTS misa_bank_account_maps (
  id SERIAL PRIMARY KEY,
  account_number VARCHAR(50) NOT NULL UNIQUE,
  bank_name VARCHAR(255),
  misa_bank_account_id VARCHAR(36),
  debit_account VARCHAR(20),
  updated_by_id INTEGER,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP(3) NOT NULL
);

CREATE TABLE IF NOT EXISTS misa_receipt_syncs (
  id SERIAL PRIMARY KEY,
  source_type VARCHAR(20) NOT NULL,
  sepay_transaction_id INTEGER UNIQUE,
  cash_flow_id INTEGER UNIQUE,
  voucher_type INTEGER NOT NULL DEFAULT 1,
  misa_org_ref_id VARCHAR(36) UNIQUE,
  misa_refno VARCHAR(100),
  status "MisaSyncStatus",
  synced_at TIMESTAMP(3),
  sync_retries INTEGER NOT NULL DEFAULT 0,
  confirmed BOOLEAN NOT NULL DEFAULT false,
  callback_received_at TIMESTAMP(3),
  error_message TEXT,
  payload_hash VARCHAR(64),
  note TEXT,
  unblocked_at TIMESTAMP(3),
  updated_by_id INTEGER,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS misa_receipt_syncs_status_idx ON misa_receipt_syncs (status);

-- Quyền mới (giống cách khai báo vat_invoices:*). Gán cho vai trò Kế toán trong Phân quyền sau khi chạy.
INSERT INTO permissions (name, resource, action, description, category, scope, "createdAt", "updatedAt")
VALUES
  ('cashflows_misa:view',   'cashflows_misa', 'view',   'Xem trang Sổ quỹ Misa (tiền thu khách cần đẩy sang MISA)', 'Tài chính', 'all', NOW(), NOW()),
  ('cashflows_misa:push',   'cashflows_misa', 'push',   'Đẩy tiền thu của khách sang MISA (Thu tiền gửi), gán khách MISA, bỏ chặn, đánh dấu đã nhập tay', 'Tài chính', 'all', NOW(), NOW()),
  ('cashflows_misa:delete', 'cashflows_misa', 'delete', 'Xoá chứng từ thu tiền đã đẩy sang MISA', 'Tài chính', 'all', NOW(), NOW()),
  ('misa_settings:edit',    'misa_settings',  'edit',   'Cấu hình MISA: tài khoản ngân hàng, TK Nợ; kéo danh mục tài khoản ngân hàng', 'Cấu hình', 'all', NOW(), NOW())
ON CONFLICT (name) DO NOTHING;
