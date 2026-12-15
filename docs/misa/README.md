# MISA — tóm tắt API + đối chiếu với POS

Nguồn: developer.misa.vn (AMIS Kế toán V1.0.0 phát hành 05/08/2026; meInvoice cập nhật 17/11/2026), tải 14/12/2026.
Bản đầy đủ: [amiskt-api.md](amiskt-api.md), [meinvoice-api.md](meinvoice-api.md), mã lỗi: [amiskt-errors.md](amiskt-errors.md), [meinvoice-errors.md](meinvoice-errors.md).

---

## 1. AMIS Kế toán (`https://developer.misa.vn/apis` + `/amiskt/v1/...`)

### Xác thực
- Header `ClientID` (MISA cấp khi đăng ký tích hợp) cho **mọi** API.
- `POST /amiskt/v1/token` body `{access_code, org_company_code}` → `Data.access_token` (hạn **24h**, `expired_time`).
  - `access_code`: lấy trong app AMIS KT bằng tài khoản quản trị; `org_company_code`: mã tự đặt.
- API nghiệp vụ: header `X-MISA-AccessToken`. Gặp `InvalidToken` / `ExpiredToken` / `InvalidAccessToken` → lấy token mới.
- Response chung: `Success` → `ErrorCode` → `Data` (kiểm theo thứ tự này).

### Danh mục
| Danh mục | Lấy `get_dictionary` (`data_type`) | Đẩy `save_dictionary` (`dictionary_type`) |
|---|---|---|
| Đối tượng (KH / NCC / NV) | 1 | 1 |
| Nhóm đối tượng | — | 2 |
| Vật tư hàng hoá | 2 | 3 |
| Nhóm VTHH | 14 | 4 |
| Kho | 3 | có |
| Đơn vị tính | 4 | có |
| Cơ cấu tổ chức (chi nhánh → `branch_id`) | 6 | — |
| Tài khoản ngân hàng | 8 | có |
| Khoản mục chi phí | có | 9 |
| Hệ thống tài khoản | 5 | — |
| Điều khoản thanh toán | 11 | — |

- `get_dictionary`: `skip/take` (phân trang), `last_sync_time` (chỉ lấy bản ghi đổi từ mốc), `branch_id`.
- `save_dictionary`: **chỉ tạo mới** (`State = 1: Thêm`) — tài liệu không có sửa / xoá danh mục. Bất đồng bộ, kết quả về callback (`data_type = 7`).
- `get_dictionary_delete`: danh mục đã xoá (theo `last_sync_time`, take ≤ 100).
- Đối tượng: `account_object_type` 0 = tổ chức, 1 = cá nhân; `is_customer` / `is_vendor` / `is_employee`; `receive_account`, `pay_account`, `due_time` (số ngày nợ); NV bắt buộc `organization_unit_id`.

### Chứng từ — `POST /amiskt/v1/save` body `{org_company_code, voucher: [...]}`
**Bất đồng bộ**: `Success = true` chỉ là "đã vào hàng đợi"; kết quả thật về callback. Tối đa **500 dòng/chứng từ**. `org_refid` (GUID do mình sinh, lưu lại) là khoá.

| voucher_type | Chứng từ | reftype chính |
|---|---|---|
| 13 | Chứng từ bán hàng (sa_voucher) | 3530 chưa thu tiền · 3531 tiền mặt · 3537 chuyển khoản · 3570–3572 bán dịch vụ |
| 11 | Hoá đơn bán hàng (sa_invoice) | 3560 trong nước |
| 12 | Trả lại hàng bán | 3540 giảm trừ công nợ · 3541 tiền mặt (+ nhập kho 2013, hoá đơn 3403) |
| 10 | Giảm giá hàng bán | 3550 giảm trừ công nợ · 3551 tiền mặt (hoá đơn 3565) |
| 20 | Đơn đặt hàng | 3520 |
| 5 | Thu tiền mặt (phiếu thu) | 1010 |
| 1 | Thu tiền gửi | 1500 (`reason_type_id` bắt buộc, vd 29 = thu KH không theo hoá đơn) |
| 4 / 3 | Chi tiền mặt / chi tiền gửi | — |
| 18 | Mua hàng nhập kho | 302 chưa TT · 307 TM · 308 UNC · 309 CK (hoá đơn mua 3400) |
| 17 / 21 / 16 / 14 | Mua dịch vụ / Đơn mua hàng / Trả lại hàng mua / Giảm giá hàng mua | — |
| 7 | Nhập kho | 2013 từ hàng bán trả lại · 2014 khác · 2015 từ kiểm kê … |
| 8 | Xuất kho | 2020 bán hàng · 2021 cho chi nhánh khác · 2022 khác · 2026 từ kiểm kê … |
| 9 | Chuyển kho | 2030 kiêm vận chuyển nội bộ · 2031 gửi bán đại lý · 2032 chuyển kho nội bộ |
| 19 | Kiểm kê kho | 2060 |
| 6 | Chứng từ khác | — |

Chứng từ bán hàng (13), điểm cần nhớ:
- Bắt buộc: `org_refid`, `org_refno`, `branch_id`, `reftype`, `posted_date`, `refdate`, `is_sale_with_outward`, các tổng (`total_*` cả `_oc`), `detail`.
- `is_sale_with_outward = true` → bắt buộc `in_outward` (reftype 2020). Kèm hoá đơn → `sa_invoice` (reftype 3560, `inv_no/inv_series/inv_template_no` bắt buộc nếu đã xuất HĐ trước).
- Dòng: `debit_account`, `credit_account`, `stock_code`, `unit_name`, `main_*`, **`exchange_rate_operator` ("*")** và **`main_convert_rate`** bắt buộc (thiếu → "Sổ chi tiết VTHH" lỗi). `vat_rate`: 0/5/8/10, -1 KCT, -2 KKKNT, -3 khác (`other_vat_rate`). Có `is_promotion`, `is_commercial_abatement` (dòng CKTM, chỉ 3530/3531/3537), `lot_no`, `expiry_date`.
- Có thể map bằng mã thay vì id: `account_object_code`, `inventory_item_code`, `stock_code`, `unit_name`, `employee_code`.
- Tham chiếu chứng từ (vd phiếu thu ↔ chứng từ bán): mảng `reference` ngang cấp `voucher` (`org_refid/org_refno/org_reftype` + `org_refer_refid` hoặc `org_refer_refno`, `org_refer_reftype`).

Xoá: `DELETE /amiskt/v1/delete` `{org_company_code, voucher:[{voucher_type, org_refid}]}` — chỉ xoá được **đề nghị chưa lập thành chứng từ**; đã lập → `IsCreatedVoucher`, kế toán phải xoá chứng từ trong AMIS trước.

### Callback (mình host, MISA gọi vào)
- Input: `{success, app_id, error_code, error_message, signature, data_type, org_company_code, data}`; `data` là **chuỗi JSON** mảng `{org_refid, success, error_code, error_message, session_id, voucher_type, error_call_back_message}`.
- `data_type`: 1 cất · 2 xoá · 3 sửa · 6 đồng bộ phiếu xuất kho · 7 sinh danh mục.
- `signature = HMAC-SHA256(data, key = ClientID)` dạng hex thường → dùng để chặn request giả.
- Output phải đúng chuẩn: `{"Success": true, "ErrorMessage": ""}` hoặc `{"Success": false, "ErrorCode": "InvalidParam", "ErrorMessage": "Signature invalid"}`. Nên lưu thô rồi xử lý nền.
- Không nhận được callback → `POST /amiskt/v1/get_call_back_detail_error` `{from_date, to_date, skip, take}`.

### Lấy dữ liệu về (đều phân trang, take ≤ 100, có `last_sync_time`)
- `get_list_inventory_balance` — tồn kho theo kho (`stock_id`, `branch_id` null = tất cả); `get_list_inventory_balance_delete`.
- `get_list_acc_obj_debt` — công nợ: `data_type` 0 phải thu / 1 phải trả → `debt_amount`, `invoice_debt_amount` theo đối tượng + chi nhánh.
- `get_company_info`.

Mã lỗi: Exception, InvalidAppID, InvalidToken, ExpiredToken, InvalidParam, IsCreatedVoucher, VoucherNotFound, DBAmisNotConnectDBACT, InvalidAccessToken, AppIDDisconnect.

---

## 2. meInvoice (`https://developer.misa.vn/apis/itg/meinvoice/`)

### Xác thực
- Header `ClientID` (+ `ClientSecret` khi lấy token), sau đó `Authorization: Bearer <token>`.
- `POST /invoice/token` `{taxcode, username, password, deviceId?}` — token **14 ngày**, giới hạn 10 req/60s. Bật 2FA → lỗi `TwoFactorAuthen` → `POST /invoice/token/2fa` (nhớ thiết bị bằng `DeviceID`) → `POST /invoice/token/refresh`.
- Luồng **hoá đơn nháp** (`/invoiceweb/*`) dùng token riêng: `POST /invoiceweb/token`, header `TaxCode`.

### Ba luồng
1. **Phát hành thẳng (HSM / MTT)** — `POST /invoice/publishing` `{SignType: 2|5, InvoiceData[]}`.
   - SignType 2 = HSM (cần chứng thư số từ xa, kiểm bằng `GET /invoice/get-certificates`); 5 = HĐ máy tính tiền.
   - ≤ 30 HĐ/request, ≤ 400 dòng/HĐ, `RefID` duy nhất (khoá chống trùng); **gửi tuần tự theo từng ký hiệu**.
   - Kết quả ở `PublishInvoiceResult[i]` (ErrorCode null = OK) → lưu **TransactionID** (mã tra cứu).
   - Retry khi `InvoiceDuplicated`, `InvoiceNumberNotCotinuous`. Xem trước: `POST /invoice/unpublishview`.
2. **Ký USB token** — `POST /invoice/publishing/token` (SignType 1, tạo XML) → ký bằng tool local `{computerName}:12019/api/SignXML` → `POST /invoice/publishing/token` với `PublishInvoiceData`.
3. **Đẩy hoá đơn nháp lên web meInvoice** (kế toán tự ký/phát hành trên app3.meinvoice.vn) — `POST /invoiceweb/insert` (≤ 30/lô, trùng theo RefID), `getlist` theo RefID (lấy số HĐ, mã tra cứu về), `DELETE /invoiceweb/delete` (chỉ HĐ chưa phát hành).

### InvoiceData — trường chính
- `RefID`, `InvSeries` (từ `GET /invoice/templates`), `InvDate` (yyyy-MM-dd), `PaymentMethodName` (TM/CK), `IsInvoiceSummary`.
- Người mua: `BuyerLegalName` + `BuyerAddress` bắt buộc khi có `BuyerTaxCode`; `BuyerFullName`, `BuyerEmail` (1 email), `BuyerCode`, `BuyerIDNumber` (12 số)…
- Tổng: `TotalSaleAmount(OC)`, `TotalDiscountAmount(OC)`, `TotalAmountWithoutVAT(OC)`, `TotalVATAmount(OC)`, `TotalAmount(OC)`, `TotalAmountInWords`.
- `OriginalInvoiceDetail[]`: `ItemType` (1 thường, 2 khuyến mại, 3 dòng CKTM, 4 ghi chú), `SortOrder`, `LineNumber`, `ItemCode/Name`, `UnitName`, `Quantity`, `UnitPrice`, `AmountOC`, `DiscountRate`, `DiscountAmountOC`, `AmountWithoutVATOC`, `VATRateName` ("0%/5%/8%/10%", KCT, KKKNT, `KHAC:x%`), `VATAmountOC`.
- `TaxRateInfo[]` (bắt buộc HĐ GTGT): tổng theo từng thuế suất. `OptionUserDefined`: số chữ số thập phân (round từng phần rồi cộng).
- Thay thế / điều chỉnh: `ReferenceType` (1 thay thế, 2 điều chỉnh), `OrgInvoiceType`, `OrgInvTemplateNo`, `OrgInvSeries`, `OrgInvNo`, `OrgInvDate`, `InvoiceNote` + **`AdjustReplaceReasonCode` bắt buộc từ 15/12/2026** (mã 1–14 theo Phụ lục XVII; vd 4 = CKTM, 5 = trả lại hàng, 13 = lập sai).
- Ký hiệu: ký tự 1 = loại (1 GTGT, 2 bán hàng, 5 vé, 6 PXK); ký tự 2 = C có mã / K không mã; ký tự 5 = T thường / M máy tính tiền; năm tự đổi theo `InvDate`.

### Sau phát hành
- `POST /invoice/status` (theo TransactionID hoặc RefID; poll 3–5s, tối đa 3 lần), `publishview` (link xem, có hạn), `Download` (Pdf/Xml), `sendemail`, `voucher-paper` (chuyển HĐ giấy, ≤ 50), `paging` (danh sách theo ký hiệu).
- Biên lai điện tử: nhóm `/receipt123/*` (token, templates, phát hành, status, download).
- Rate limit trả HTTP 429 `TooManyRequests`.

---

## 3. Đối chiếu với module `src/misa-sync` hiện có (origin/main ab509f6f)

Đang có:
- Lấy token + cache; kéo danh mục về bảng riêng: vật tư (2), kho (3), đối tượng (1), cơ cấu tổ chức (6), đơn vị tính (4); cron 6 giờ (bật/tắt trong Cài đặt).
- Đẩy **Chứng từ bán hàng (13, reftype 3530) kiêm xuất kho (2020) kèm hoá đơn (3560)** từ hoá đơn POS: tạo lẻ, hàng loạt, retry, xoá; trạng thái trên `invoices.misa*`.
- Endpoint callback `POST /misa/callback` (public).

Khác tài liệu / còn thiếu:
1. **Callback không kiểm `signature`** (HMAC-SHA256 data với ClientID) trong khi endpoint public → ai cũng gửi được để đổi trạng thái đồng bộ hoá đơn.
2. **Callback trả `{success, message}`** — tài liệu yêu cầu `{Success, ErrorMessage[, ErrorCode]}`. Code còn đọc `status / voucher_id / voucher_no` mà tài liệu không có.
3. Chưa dùng `get_call_back_detail_error` để bù khi lỡ callback.
4. `reftype` luôn 3530 (chưa thu tiền), chưa theo hình thức thanh toán (3531 TM / 3537 CK); `posted_date` / `refdate` lấy thời điểm đẩy chứ không phải ngày hoá đơn.
5. Kéo danh mục chưa dùng `last_sync_time` (lấy lại toàn bộ) và chưa xử lý danh mục đã xoá (`get_dictionary_delete`).
6. Chưa có: trả hàng bán (12), phiếu thu / thu tiền gửi (5 / 1), mua hàng nhập kho (18), chuyển kho (9), kiểm kê (19), đẩy khách hàng mới (save_dictionary 1), kéo tồn kho / công nợ từ AMIS để đối chiếu.
7. Chưa tích hợp meInvoice (POS chưa có code phát hành hoá đơn điện tử).
