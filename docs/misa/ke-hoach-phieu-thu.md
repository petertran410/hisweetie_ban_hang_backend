# Kế hoạch: đồng bộ tiền thu của khách POS → MISA AMIS

Cập nhật 15/12/2026. Trang mới **`/tai-chinh/so-quy-misa`** gom 2 nguồn vào một danh sách để đẩy sang MISA:

| Nguồn | Lấy từ | Đơn vị đẩy | Chứng từ MISA |
|---|---|---|---|
| **A. Giao dịch SePay** | Trang `/tai-chinh/bien-dong-so-du`, trạng thái `Hoàn thành` | 1 giao dịch ngân hàng (có thể gồm nhiều phiếu thu) | Thu tiền gửi |
| **B. Phiếu thu chuyển khoản nhập tay** | Sổ quỹ, phiếu thu chuyển khoản **không gắn giao dịch SePay** | 1 phiếu thu | Thu tiền gửi |

Làm theo khuôn đẩy hoá đơn VAT (`/don-hang/hoa-don-vat`, `src/misa-sync/`). Số liệu đo trên bản dữ liệu dev chép từ prod ngày 14/12/2026 (chỉ đọc), từ 01/11/2026.

## 1. Quyết định đã chốt

| # | Vấn đề | Quyết định |
|---|---|---|
| 1 | Nguồn A: đơn vị đồng bộ | 1 giao dịch SePay "Hoàn thành" = 1 chứng từ |
| 2 | Nguồn A: số chứng từ | `sepay_transactions.reference_number`. Trống hoặc trùng giao dịch khác thì `{mã tham chiếu hoặc SP}-{sepay_id}` |
| 3 | Nguồn A: ngày | `sepay_transactions.transaction_date` (giờ VN) |
| 4 | Nguồn A: nhiều khách POS | Gộp số tiền theo **đối tượng MISA**: cùng đối tượng → 1 dòng; khác đối tượng → mỗi đối tượng 1 dòng trong cùng chứng từ. Khách chưa ghép: mỗi khách POS 1 dòng, không có đối tượng |
| 5 | Nguồn B: đơn vị, số chứng từ, ngày | 1 phiếu = 1 chứng từ; số chứng từ = mã phiếu POS (`cash_flows.code`); ngày = `cash_flows.transDate` (giờ VN). **Không đồng bộ phiếu thu tiền mặt** (chốt 15/12) |
| 6 | Mốc bắt đầu (tránh trùng chứng từ kế toán đã nhập tay) | Từ **13/12/2026** cho cả 2 nguồn (chốt 15/12). Dòng kế toán **đã nhập tay trên AMIS** (vd `TT089928`) thì người dùng bấm "Đánh dấu đã nhập tay" → trạng thái `SKIP`, loại khỏi đồng bộ (chốt 15/12) |
| 7 | Nhân viên thu nợ | Để trống |
| 8 | Khách có MST nhưng chưa có trên MISA | Tạo thử 1–2 đối tượng qua `save_dictionary` trước khi làm hàng loạt |
| 9 | Khách chưa ghép được đối tượng MISA | **Vẫn cho đẩy**, để trống đối tượng (chốt 15/12). Chỉ cảnh báo, không chặn |
| 10 | Lý do thu và Diễn giải | **Cùng một nội dung** `Thu tiền của {tên}`: `journal_memo` = `detail[].description`. Đã ghép MISA → tên đối tượng MISA. **Chưa ghép → `{mã KH POS} - {tên khách POS}`**, và **để trống mã, tên đối tượng** trên chứng từ (chốt 15/12). Nhiều khách nối bằng `, `. Số chứng từ > 20 ký tự → lấy phần trước dấu `-` đầu tiên (chốt 15/12) |
| 11 | Số tiền nhỏ | **Loại phiếu thu / giao dịch < 1.000 đ** (vd phiếu làm tròn 0,1 đ) (chốt 15/12) |
| – | TK Có | Cố định `131` |

## 2. Nguồn A: giao dịch SePay "Hoàn thành"

Trạng thái **không lưu cột**, được suy ra khi đọc (`SepayMatchService.buildMatchInfo`, `src/sepay/sepay-match.service.ts`). Code mới gọi lại đúng hàm này, không viết lại logic.

| Cách hoàn thành | Điều kiện | Nối sang phiếu thu |
|---|---|---|
| Webhook vào hoá đơn | `invoice_payments.sepay_transaction_id = sepay_id`, `status <> 2` | `invoice_payments.cashFlowId` (`TTHD…`) |
| Webhook vào đơn hàng | `order_payments.sepay_transaction_id = sepay_id`, `status <> 2` | Không có khoá ngoại; phiếu `TTDH…` có `sepay_reference_code = reference_number` |
| Xác nhận tay | `sepay_allocations` còn phiếu hiệu lực, không còn tiền chưa gắn | `sepay_allocations.cash_flow_id` |

Phiếu thu huỷ có `cash_flows.status = 2`.

**Số liệu (từ 01/11):** webhook đơn hàng 2.402 giao dịch (mỗi giao dịch 1 phiếu); webhook hoá đơn 27; xác nhận tay 1.514 (1.032 một phiếu, 454 nhiều phiếu nhiều khách, trong đó chỉ 25 khác mã khách gốc); chưa xử lý 74.

**Điều kiện được đẩy:**
- Trạng thái `completed`, `amount_in > 0`, `transaction_date >= 13/12/2026`.
- Không phải quỹ VPSG (hàm có sẵn `isVpsgTransaction`).
- Tài khoản ngân hàng đã cấu hình MISA (mục 6). Không bắt buộc ghép được khách MISA (quyết định 9).

## 3. Nguồn B: phiếu thu nhập tay

**Phiếu thuộc nguồn B** khi đủ tất cả:
- `isReceipt = true`, `method = 'transfer'`, `status <> 2`, `partnerType = 'C'`, `currency = 'VND'`, `transDate >= 13/12/2026`.
- **Phiếu tiền mặt (`method = 'cash'`) không đồng bộ** (chốt 15/12): không hiện trên trang, kế toán tự xử lý trên AMIS.
- Mã phiếu **không** bắt đầu bằng `TTTU` (chuyển tạm ứng đơn → hoá đơn; tiền thật đã nằm ở phiếu `TTDH…`).
- **Không gắn giao dịch SePay**: `sepay_reference_code` trống, không có trong `sepay_allocations.cash_flow_id`, không có `invoice_payments` nối tới phiếu mà có `sepay_transaction_id`.
- Tài khoản không phải quỹ VPSG (`bank_accounts.id = 19`).

**Số liệu (từ 01/11, đã bỏ `TTTU`):**

| Loại | Phiếu | Tiền | Ghi chú |
|---|---|---|---|
| Chuyển khoản, có tài khoản | 153 (`TT08…` 145, `TTDH…` 8) | ~20,5 tỷ | 137 phiếu vào VCB `QRPSEP1ZZZZ54900790` (~19,2 tỷ): tiền chuyển thẳng vào VCB, SePay không ghi nhận |
| Chuyển khoản, không có tài khoản | 6 | ~0,6 tỷ | Chặn: "Thiếu tài khoản ngân hàng" |
| Tiền mặt (không đồng bộ) | 161 | ~7,9 tỷ | Loại khỏi trang |

**Chứng từ dựng ra:**

| Trường | Giá trị (Thu tiền gửi) |
|---|---|
| `voucher_type` / `reftype` | `1` / `1500` |
| `reason_type_id` | `29` (thu khách hàng không theo hoá đơn) |
| `org_refno`, `refno_finance` | `cash_flows.code` |
| `posted_date`, `refdate` | `transDate` |
| Tài khoản ngân hàng | Theo `cash_flows.accountId` → bảng ánh xạ (mục 6) |
| Dòng hạch toán | Nợ = TK Nợ của tài khoản ngân hàng, Có `131` |
| Đối tượng | Ghép theo mục 5; không ghép được thì để trống |
| `journal_memo`, `detail[].description` | `Thu tiền của {tên khách hàng}` (quyết định 10) |

**Cảnh báo trùng với SePay:** phiếu nhập tay chuyển khoản mà có giao dịch SePay **chưa xử lý** cùng tài khoản, cùng số tiền, lệch ≤ 3 ngày thì chặn mặc định với lý do "Có thể trùng giao dịch SePay chưa xử lý", người dùng xem rồi bỏ chặn. Từ 01/11 có 3 phiếu như vậy (`TT087607`, `TT088055`, `TTDH130583-2`). Nếu thật sự trùng, nên gắn giao dịch SePay với phiếu trên trang Biến động số dư thay vì đẩy 2 lần.

## 4. Chứng từ của nguồn A (Thu tiền gửi)

| Trường MISA | Giá trị |
|---|---|
| `voucher_type` / `reftype` / `reason_type_id` | `1` / `1500` / `29` |
| `org_refid` | UUID sinh lần đầu, lưu ở bảng trạng thái (mục 7); đẩy lại dùng lại |
| `org_refno`, `refno_finance` | Số chứng từ (quyết định 2) |
| `posted_date`, `refdate` | `transaction_date` giờ VN, `yyyy-MM-dd HH:mm:ss` |
| `branch_id` | `MISA_BRANCH_ID` |
| Đối tượng đầu chứng từ | 1 đối tượng: đối tượng đó. Nhiều đối tượng: đối tượng có số tiền lớn nhất (**cần xác minh**). Không có khách nào ghép được: để trống |
| `bank_account_*` | Theo **số tài khoản thật** `sepay_transactions.account_number` (mục 6) |
| `journal_memo` (Lý do thu) | `Thu tiền của {tên khách hàng}` (quyết định 10) |
| `currency_id`, `exchange_rate` | `VND`, `1` |
| `total_amount(_oc)` | `amount_in` |
| `detail[]` | Mỗi đối tượng 1 dòng (khách chưa ghép: mỗi khách POS 1 dòng, để trống `account_object_*`): Nợ TK cấu hình, Có `131`, số tiền = tổng phiếu của dòng đó, `description` (Diễn giải) = đúng nội dung `journal_memo` |

Kiểm trước khi gửi: tổng `detail[].amount` = `amount_in`.

**Ví dụ kiểm thử:**
- `TT089928` → giao dịch MB `107107344`, số `FT26348748420636`, 1 dòng Nợ `11217` / Có `131`, `LINHLY`, 5.160.000.
- Giao dịch ACB `107499993`, mã `20568`, 217.683.000 → phiếu `TT089949` + `TT089950` (`KH003294.1`, `KH003294`) → 1 chứng từ, 1 dòng, đối tượng `5801463270`.

## 5. Ghép khách POS → đối tượng MISA (dùng chung cho 2 nguồn)

Thứ tự thử, dừng ở bước đầu tiên ra **đúng 1** đối tượng:
1. `customers.misa_account_object_id` đã lưu (chọn tay hoặc ghép trước).
2. MST (`taxCode`, trống thì `identificationNumber`) khớp đúng 1 `misa_account_objects.companyTaxCode`.
3. `invoiceBuyerName` khớp đúng 1 tên đối tượng MISA (chuẩn hoá khoảng trắng, không phân biệt hoa thường).
4. Không ra hoặc ra nhiều: **vẫn đẩy được**, để trống đối tượng; dòng hiện cảnh báo "Chưa ghép khách MISA", người dùng có thể chọn tay trước khi đẩy.

Kết quả ghép (tự động hoặc tay) lưu vào khách, dùng cho mọi chứng từ sau. Không dùng tên khách POS (khớp 0 trên prod).

## 6. Tài khoản ngân hàng

POS lưu **tài khoản ảo (VA)** cho BIDV, VCB; MISA lưu **số tài khoản thật**. Nguồn A biết số thật (`sepay_transactions.account_number`), nguồn B chỉ biết tài khoản POS (`cash_flows.accountId`). Vì vậy:

- Bảng `misa_bank_account_maps` theo **số tài khoản thật**: `account_number`, `misa_bank_account_id` (gợi ý theo số, sửa được), `debit_account` (kế toán nhập, ví dụ MB → `11217`).
- `bank_accounts` (POS) thêm `misa_bank_account_map_id` để nối tài khoản POS (kể cả VA) sang dòng trên.

| Tài khoản thật | Tài khoản POS (id) |
|---|---|
| BIDV `8601539888` | VA `96460248888` (4) |
| Vietcombank `1234278888` | VA `QRPSEP1ZZZZ54900790` (18) |
| ACB `616233666` | `616233666` (5) |
| MB `3095686868` | `3095686868` (1) |
| Techcombank `19039846694018` | `19039846694018` (16) |
| Techcombank `111337979`, ACB `64508888` | (20), (21): mỗi tài khoản 1 phiếu tay từ 01/11 |
| BIDV `8876666767` (quỹ VPSG, loại) | VA `962478876666767` (19) |

## 7. Thay đổi dữ liệu (migration)

**Bảng mới `misa_receipt_syncs`** giữ trạng thái đồng bộ cho cả 2 nguồn (không rải cột sang `sepay_transactions` và `cash_flows`):
- `source_type` (`SEPAY` | `CASH_FLOW`), `sepay_transaction_id` (unique, null được), `cash_flow_id` (unique, null được);
- `voucher_type`, `misa_org_ref_id` (unique), `misa_refno`;
- `status` (enum `MisaSyncStatus`), `synced_at`, `sync_retries`, `confirmed`, `callback_received_at`, `error_message`;
- `payload_hash`: băm số chứng từ, ngày, tài khoản, danh sách (đối tượng, số tiền). Lệch với hash hiện tại thì hiện "Đã thay đổi sau khi đẩy".

Chứng từ chưa từng đẩy thì chưa có dòng trong bảng; trang tính danh sách "cần đẩy" từ 2 nguồn rồi ghép với bảng này.

**`customers`** thêm `misa_account_object_id`, `misa_account_object_code`.

**Bảng mới** `misa_bank_accounts` (kéo `get_dictionary` `data_type = 8`), `misa_bank_account_maps` (mục 6); `bank_accounts` thêm `misa_bank_account_map_id`.

## 8. Backend (`src/misa-sync/`)

**Phần gọi MISA dùng chung** (`misa-client.service.ts`): `save`, `delete(voucherType, orgRefId)`, `saveDictionary`, `getCallbackResults`; token, thử lại lỗi tạm thời, làm mới token. **Đã làm:** luồng hoá đơn VAT (`misa-voucher.service.ts`) giữ nguyên code cũ, không chuyển sang dùng phần này (test cũ dựng service theo tham số vị trí; tránh đụng luồng đang chạy).

**Đã làm (khác bản kế hoạch):** kiểm tra lại kết quả khi lỡ callback là nút bấm (`POST /misa/receipt/reconcile`), chưa chạy định kỳ. Chữ ký callback bật/tắt bằng env `MISA_CALLBACK_SIGNATURE` = `enforce` (mặc định) | `log` | `off`. Dòng nhập tay: `POST /misa/receipt/mark-manual/:key`, `unmark-manual/:key`. SQL: `docs/misa/sql/2026-12-15-so-quy-misa.sql`.

**Sửa callback** `POST /misa/callback`:
- Kiểm `signature` = HMAC-SHA256(`data`, key = `MISA_CLIENT_ID`), hex chữ thường; sai thì từ chối.
- Trả đúng `{Success, ErrorMessage}`.
- Tìm theo `org_refid`: `voucher_type` `1` → `misa_receipt_syncs`; `13` → `invoices`; `data_type = 7` → đối tượng tạo thử.

**`misa-receipt.service.ts`:**
- `listRows(filter)`: hợp 2 nguồn thành 1 danh sách, mỗi dòng có `sourceType`, khoá nguồn, ngày, tài khoản, khách POS → đối tượng MISA, số tiền, phiếu liên quan, trạng thái MISA, lý do chặn.
- `buildVoucher(row)`: dựng chứng từ theo nguồn (mục 3, 4) hoặc trả lý do chặn.
- `preview`, `create`, `bulkCreate`, `delete`, `retry`, `pushCandidates`. Kiểm điều kiện ngay trong `create`.

**API mới** `/misa/receipt/*` (khoá dòng dạng `sepay:{sepayId}` hoặc `cf:{code}`):

| API | Việc |
|---|---|
| `GET list`, `GET totals` | Danh sách và tổng theo bộ lọc |
| `GET push-candidates` | Khoá các dòng cần đẩy theo bộ lọc |
| `POST preview/:key` | Trả JSON chứng từ, **không gửi** |
| `POST create/:key`, `POST bulk-create` | Đẩy lẻ, đẩy hàng loạt (lô 5) |
| `POST delete/:key` | Xoá chứng từ trên MISA |
| `POST retry` | Thử lại dòng lỗi |
| `POST unblock/:key` | Bỏ chặn "Có thể trùng giao dịch SePay" |
| `PATCH /customers/:id/misa-account-object` | Gán đối tượng MISA cho khách |
| `GET/PATCH /misa/bank-account-maps` | Cấu hình tài khoản ngân hàng |
| `POST /misa/bank-accounts/sync` | Kéo danh mục tài khoản ngân hàng |

**Quyền mới:** `cashflows_misa:view`, `:push`, `:delete`; `misa_settings:edit`.

## 9. Frontend: trang `/tai-chinh/so-quy-misa`

Menu Tài chính. Dùng lại bảng, `MisaStatusBadge`, hook đẩy theo lô và popup báo lỗi của trang hoá đơn VAT.

- **Cột:** Nguồn (SePay / Nhập tay), Ngày, Số chứng từ, Tài khoản, Phiếu thu POS (1 hoặc nhiều, bấm mở Sổ quỹ), Khách POS → Khách MISA (ô chọn khi chưa ghép), Số tiền, Trạng thái Misa, Lý do chặn / lỗi.
- **Bộ lọc:** thời gian, nguồn, loại chứng từ, tài khoản, trạng thái MISA; "Chưa ghép khách MISA"; "Có thể trùng SePay"; "Đã thay đổi sau khi đẩy"; "Không còn hợp lệ nhưng còn trên MISA".
- **Thao tác:** Xem trước, Đẩy, Đẩy lại, Xoá, Bỏ chặn, Đẩy hàng loạt (đã chọn hoặc theo bộ lọc), Retry.
- **Ô chọn khách MISA:** tìm theo mã, tên, MST; lưu vào khách POS.

**Cài đặt → Misa → Tài khoản ngân hàng:** bảng tài khoản thật (mục 6), ô chọn tài khoản MISA, ô TK Nợ, danh sách tài khoản POS nối vào; nút kéo danh mục.

## 10. Tạo đối tượng MISA (thử 1–2 đối tượng)

Nút "Tạo trên MISA" chỉ hiện khi khách **có MST** và không ghép được; gửi `save_dictionary` (`dictionary_type` 1, `State` 1, mã = MST, tên = `invoiceBuyerName` hoặc tên khách, địa chỉ = `invoiceAddress`, `is_customer` true; `gender`, `account_object_type` cần xác minh). Callback `data_type = 7` thành công thì kéo lại danh mục đối tượng. Chỉ thử 1–2 khách cùng kế toán trước khi làm hàng loạt.

## 11. Trường hợp biên

| Tình huống | Xử lý |
|---|---|
| Nguồn A: phiếu bị huỷ sau khi đẩy → giao dịch không còn "Hoàn thành" | Không tự gọi MISA; hiện ở "Không còn hợp lệ nhưng còn trên MISA", người dùng bấm Xoá. `IsCreatedVoucher` thì báo kế toán xoá trên AMIS trước |
| Nguồn B: phiếu bị huỷ sau khi đẩy | Như trên |
| Nguồn B: phiếu tay sau đó được gắn vào giao dịch SePay (chuyển sang nguồn A) | Dòng nguồn B thành "Không còn hợp lệ"; xoá chứng từ cũ rồi đẩy theo nguồn A |
| Chia lại khách, sửa số tiền, đổi tài khoản sau khi đẩy | Hash lệch → "Đã thay đổi sau khi đẩy"; Đẩy lại dùng cùng `org_refid` |
| Đẩy lại chứng từ đã đồng bộ | Xác nhận như "Đẩy lại Misa" của hoá đơn |
| Giao dịch không có mã tham chiếu hoặc trùng mã | Số chứng từ dự phòng (quyết định 2) |
| Một hoặc nhiều khách chưa ghép (kể cả trong giao dịch nhiều khách) | Vẫn đẩy; dòng của khách chưa ghép để trống đối tượng. Ghép sau khi đẩy → hash lệch → "Đã thay đổi sau khi đẩy", Đẩy lại để gắn đối tượng |
| Tài khoản ngân hàng chưa cấu hình / phiếu chuyển khoản thiếu tài khoản | Chặn kèm lý do |
| Lỡ callback | Định kỳ gọi `get_call_back_detail_error` cho dòng `PENDING` quá 30 phút |

## 12. Các bước triển khai và cách kiểm chứng

| Bước | Việc | Kiểm chứng |
|---|---|---|
| 1 | Tách `misa-client`, sửa callback | Test cũ của hoá đơn vẫn qua; test chữ ký đúng/sai, định dạng trả lời, phân loại theo `voucher_type` |
| 2 | Migration; kéo danh mục tài khoản ngân hàng; cấu hình tài khoản | 5 tài khoản thật đang dùng (trừ VPSG) đủ tài khoản MISA và TK Nợ; các VA nối đúng tài khoản thật |
| 3 | `misa-receipt.service`: hợp 2 nguồn, dựng chứng từ, `preview` | Test đơn vị: 2 ví dụ mục 4; 1 phiếu tay chuyển khoản VCB; 1 phiếu tiền mặt bị loại; 1 ca trùng SePay bị chặn; 1 khách chưa ghép vẫn dựng được chứng từ (để trống đối tượng); `journal_memo` = mọi `detail[].description`. `preview` trên prod (chỉ đọc) từ 13/12: đếm theo nguồn, số đủ điều kiện, lý do chặn |
| 4 | API đẩy, xoá, retry, bỏ chặn; trang `/tai-chinh/so-quy-misa` | tsc, lint, test; xem trên trình duyệt |
| 5 | Ghép tay khách MISA; tạo thử 1–2 đối tượng | Chỉ làm khi bạn đồng ý; kiểm trên AMIS |
| 6 | Đẩy thật: 1 giao dịch SePay 1 khách, 1 giao dịch nhiều khách, 1 phiếu tay chuyển khoản, 1 giao dịch khách chưa ghép MISA; rồi một lô nhỏ | Chỉ làm khi bạn đồng ý. Kiểm chứng từ trên AMIS, callback; đối chiếu tổng với sổ phụ từng tài khoản |

## 13. Còn cần xác nhận

- **TK `131` trên AMIS có bắt buộc đối tượng không.** Tài liệu ghi `detail[].account_object_id` "bắt buộc đối với trường hợp tài khoản quản lý theo đối tượng", mà `131` thường được theo dõi theo đối tượng. Nếu bắt buộc, chứng từ không có đối tượng sẽ bị MISA trả lỗi qua callback. Xác minh ở bước 6 bằng 1 giao dịch khách chưa ghép.
- Chứng từ Thu tiền gửi nhiều dòng khác đối tượng: AMIS nhận đối tượng ở đầu chứng từ thế nào (25 giao dịch từ 01/11). Xác minh ở bước 6.
- `gender`, `account_object_type` cho đối tượng tổ chức; nội dung callback `data_type = 7`.
- Đẩy lại chứng từ đã được lập trên AMIS thì MISA xử lý thế nào (tài liệu không ghi).
