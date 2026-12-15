/**
 * Chứng từ Chuyển kho MISA (voucher_type = 9, object `in_transfer`).
 * Tài liệu: AMIS Kế toán Open API › Chứng từ › Chuyển kho.
 */
export interface MisaTransferVoucherDetailDto {
  sort_order: number;
  inventory_item_id?: string;
  inventory_item_code: string;
  inventory_item_name: string;
  inventory_item_type: number;
  inventory_resale_type_id: number;
  description: string;
  is_description: false;

  unit_id?: string;
  unit_name: string;
  main_unit_id?: string;
  main_unit_name: string;
  main_convert_rate: number;
  exchange_rate_operator: '*' | '/';

  quantity: number;
  main_quantity: number;
  /** Giá vốn: không gửi — MISA tự tính khi tính giá xuất kho. */
  unit_price_finance?: number;
  amount_finance?: number;
  /** Đơn giá bán / thành tiền (chỉ dùng cho gửi bán đại lý) — luôn 0. */
  sale_price: number;
  sale_amount: number;

  debit_account: string;
  credit_account: string;

  from_stock_id: string;
  from_stock_code: string;
  from_stock_name: string;
  to_stock_id: string;
  to_stock_code: string;
  to_stock_name: string;
  /** Địa chỉ kho xuất / kho nhập (bắt buộc theo chuẩn XML hóa đơn điện tử) */
  stock_out_address: string;
  stock_in_address: string;
}

export interface MisaTransferVoucherDto {
  voucher_type: 9;
  reftype: number;
  reftype_name: string;
  org_refid: string;
  org_refno: string;
  org_reftype_name: string;
  branch_id: string;
  /** Số chứng từ (sổ tài chính / sổ quản trị) */
  refno_finance: string;
  refno_management: string;
  /** Số chứng từ trên khối hóa đơn (Số hóa đơn PXK kiêm VCNB) */
  inv_no: string;

  refdate: string;
  posted_date: string;
  in_reforder: string;

  /** Lệnh điều động số / ngày / của */
  contract_code: string;
  contract_date: string;
  contract_owner: string;
  /** Về việc */
  journal_memo: string;
  /** Đơn vị nhận */
  account_object_id?: string;
  account_object_code: string;
  account_object_name: string;
  company_tax_code?: string;
  /** Phương tiện vận chuyển */
  transport: string;
  /** 3 = PXK kiêm vận chuyển nội bộ */
  inv_type_in: number;

  created_date: string;
  created_by: string;
  modified_date: string;
  modified_by: string;

  detail: MisaTransferVoucherDetailDto[];
}

export interface MisaSaveTransferVoucherRequestDto {
  org_company_code: string;
  voucher: MisaTransferVoucherDto[];
}
