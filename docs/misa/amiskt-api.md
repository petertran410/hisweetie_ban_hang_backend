# MISA AMIS Kế toán — Open API (bản chuyển từ developer.misa.vn, tải 14/12/2026)

## [Phần chung] Overview

Tài liệu tích hợp MISA AMIS Kế toán
Tài liệu hướng dẫn tích hợp hệ thống AMIS Kế toán vào ứng dụng của đối tác thông qua API: Xác thực, danh mục, chứng từ, xóa đề nghị sinh chứng từ, lấy tồn kho vật tư
Hướng dẫn tạo Database kiểm thử từ tài khoản chính thức để kết nối kiểm thử
B1.Đăng nhập hoặc yêu cầu người dùng có tài khoản có quyền Admin vào ứng dụng amis kế toán
Chú ý : Nếu đơn vị chưa có tài khoản AMIS Kế toán vui lòng đăng ký tài khoản dùng thử.
B2.Tạo dữ liệu mới để phục vụ việc kiểm thử tích hợp
Link hướng dẫn đăng nhập và tạo dữ liệu mới
Base URL : https://developer.misa.vn/apis
Mọi API đều yêu cầu header ClientID (Client ID được MISA cấp khi yêu cầu đăng ký sản phẩm được phê duyệt).
Thông tin cần trước khi kết nối
| Thông tin | Diễn giải |
| ClientID | Đối tác/KH cần đăng ký sử dụng API |
| access_code | Đăng nhập vào trang: https://amisapp.misa.vn/login/ với tài khoản của khách hàng (tài khoản có quyền quản trị) , sau đó làm theo hướng dẫn để lấy access_code (Xem hướng dẫn) |
| org_company_code | Mã công ty/đơn vị (mã tự đặt , ví dụ : misa, bravo) |
| Callback | Nhận kết quả xử lý của quá trình tích hợp (cần xây dựng và đăng ký theo chuẩn của MISA, app_id được mô tả ở callback chính là ClientID được đăng ký sản phẩm Amis kế toán DN). Xem hướng dẫn tại mục Callback |
Cấu trúc Response
| Trường | Diễn giải |
| Success | true = thành công, false = thất bại |
| ErrorCode | Mã lỗi trả về (VD: InvalidParam) |
| ErrorMessage | Mô tả thông tin lỗi |
| Data | Kết quả trả về của mỗi API |
Cách kiểm tra Response: Kiểm tra Success → ErrorCode → Data.
Lưu ý
- Cách người dùng thao tác trên phần mềm để kiểm trả chứng từ được đẩy lên : Xem hướng dẫn 
- API thực hiện luồng bất đồng bộ: request thành công không có nghĩa dữ liệu đã đúng.
- Tối đa 500 dòng chi tiết/chứng từ.
- Request body của API save chứng từ chỉ gồm org_company_code, voucher (object[]) — cấu trúc chi tiết voucher mô tả trong Custom Sections của từng loại chứng từ.

## [Phần chung] What's New?

What's New
- Phát hành lần đầu phiên bản V1.0.0
- Hỗ trợ 3 phân hệ: Xác thực, Danh mục (10 danh mục con), Chứng từ (19 loại chứng từ)
- Header ClientID bắt buộc cho mọi API
- Request body save chứng từ chỉ gồm org_company_code, voucher; cấu trúc voucher mô tả trong chi tiết chứng từ

## [Phần chung] Changelog

Changelog
| Version | Ngày | Thay đổi |
| V1.0.0 | 05/08/2026 | Phát hành lần đầu tài liệu API tích hợp MISA AMIS Kế toán (amiskt) |

## [Phần chung] Authentication

Xác thực
Hệ thống AMIS Kế toán sử dụng cơ chế xác thực qua ClientID và access_token.
Bước 1: ClientID (bắt buộc mọi API)
Mọi request gọi lên API đều phải chứa header ClientID — được MISA cấp khi đăng ký tích hợp.
Bước 2: Lấy access_token
- Gọi POST {BaseUrl}/amiskt/v1/token với body gồm access_code, org_company_code
- Nhận access_token từ Data.access_token (hiệu lực 24 giờ)
- Dùng token cho các API nghiệp vụ qua header X-MISA-AccessTokenBước 3: Khi token hết hạn
- Gặp lỗi InvalidToken/ExpiredToken/InvalidAccessToken → gọi lại API token để lấy access_token mới

## [Hướng dẫn] Tạo Database sandbox

B1.Đăng nhập bằng tài khoản có quyền admin vào ứng dụng amis kế toán
B2.Tạo dữ liệu mới để phục vụ việc kiểm thử tích hợp
Link hướng dẫn đăng nhập và tạo dữ liệu mới
Chú ý : Nếu đơn vị chưa có tài khoản AMIS Kế toán vui lòng đăng ký tài khoản dùng thử.

## [Hướng dẫn] Tham chiếu chứng từ

Ví dụ về mảng reference chứa các đối tượng tham chiếu:
"reference": [
 {
 "org_refid": "d3b91145-0449-4987-ac5f-5d02cfa996b2",
 "org_refno": "PT00029",
 "org_reftype": 3535,
 "org_refer_refid": "e8a1ec9b-0591-4ef4-9468-65b9b57aecbe",
 "org_refer_refno": "BH0001",
 "org_refer_reftype": 3530
 },
 {
 "org_refid": "d3b91145-0449-4987-ac5f-5d02cfa996b2",
 "org_refno": "PT00029",
 "org_reftype": 3535,
 "org_refer_refid": null,
 "org_refer_refno": "GTTS00016",
 "org_refer_reftype": 250
 }
]
- org_refid: id của chứng từ trên dữ liệu gốc. (Bắt buộc)
- org_refno: số chứng từ trên dữ liệu gốc. (Bắt buộc)
- org_reftype: loại chứng từ trên kế toán. (Bắt buộc)
- org_refer_refid: id của chứng từ tham chiếu trên dữ liệu gốc. (Bỏ trống nếu muốn tham chiếu đến chứng từ có sẵn trên kế toán)
- org_refer_refno: số chứng từ của chứng từ tham chiếu trên dữ liệu gốc / hoặc số chứng từ của chứng từ tham chiếu trên kế toán.
- org_refer_reftype: loại chứng từ của chứng từ tham chiếu trên kế toán. (Bắt buộc)Lưu ý:
 -Thông tin “reference” nằm ngang cấp và độc lập với thông tin “voucher” và “dictionary”.
 -Các thông tin “org_refid”, “org_refno”, “org_reftype”: Luôn là thông tin của chứng từ được đẩy vào kế toán qua hàm cất đề nghị sinh.
 -Các thông tin “org_refer_refid”, “org_refer_refno”, “org_refer_reftype”:
- Nếu muốn tham chiếu đến chứng từ được đẩy vào qua đầu cất đề nghị sinh chứng từ thì sẽ điền “org_refer_refid” là id của chứng từ trên dữ liệu gốc
- Nếu muốn tham chiếu đến chứng từ đã có sẵn trên kế toán thì điền “org_refer_refno” là số chứng từ trên kế toán của chứng từ muốn tham chiếu.

## Xác thực

### Xác thực — Lấy access_token

`POST /amiskt/v1/token`  (item=postamisktv1token)

API lấy access_token dùng cho các API nghiệp vụ (get_dictionary, save_dictionary, save). Token có hiệu lực 24 giờ, thời gian hết hạn trả về trong expired_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp (bắt buộc cho mọi API)Body:
- access_code — Mã kết nối lấy từ ứng dụng AMIS Kế toán (xem chi tiết ở phần tổng quan)
- org_company_code — Mã công ty/đơn vị (mã tự đặt , ví dụ : misa, bravo...)


**Query**

- `access_code` (string) **bắt buộc** — Mã kết nối lấy từ ứng dụng AMIS Kế toán (tài khoản cần quyền  quản trị dữ liệu kết nối) _vd: {access_code}_
- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (object) **bắt buộc** — Dữ liệu token trả về
  - `access_token` (string) **bắt buộc** — Mã truy cập, dùng cho header X-MISA-AccessToken của các API sau _vd: eyJhbGciOiJIUzI1NiIs..._
  - `expired_time` (string)  — Thời điểm access_token hết hạn _vd: 2026-08-05T20:00:00_

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_

**Body ví dụ**
```json
{
	"access_code": "{access_code}",
	"org_company_code": "{org_company_code}"
}
```

## Danh mục

### Danh mục › Nhóm vật tư hàng hóa — Lấy danh mục Nhóm vật tư hàng hóa

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary5)

API lấy danh sách danh mục Nhóm vật tư hàng hóa từ hệ thống AMIS Kế toán bằng tham số data_type = 14. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục lấy về: 14 = Nhóm vật tư hàng hóa  (inventory_category) _vd: 14_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 1000_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi  từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` ( Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<Inventory_Item_group>)  — Xem mô tả Inventory_Item_group

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Inventory_Item_group**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| inventory_category_id | GUID | Id nhóm vật tư |
| inventory_category_code | string | Mã nhóm vật tư. |
| inventory_category_name | string | Tên nhóm vật tư |
| grade | int | Cấp bậc của từng nhóm (bắt đầu từ 1) |
| is_parent | bool | Là nhóm cha của nhóm vật tư/hàng hóa khác |
| is_system | bool | Là Hệ thống |
| branch_id | Guid | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| parent_id | Guid | ID của nhóm cha |
| inactive | bool | Ngừng theo dõi |
| created_date | string | Ngày tạo. |
| created_by | string | Người tạo |
| modified_date | string | Ngày sửa |
| modified_by | string | Người sửa |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| cm_id | string | ID của vật tư kết nối được lấy từ cm |
| description | string | Mô tả loại hàng hóa |
| misa_code_id | string | |

**Body ví dụ**
```json
{
  "data_type": 14,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

### Danh mục › Nhóm vật tư hàng hóa — Đẩy (tạo mới) danh mục Nhóm vật tư hàng hóa

`POST /amiskt/v1/save_dictionary`  (item=postamisktv1savedictionary4)

API đẩy (tạo mới) danh mục Nhóm vật tư hàng hóa từ hệ thống ERP lên AMIS Kế toán bằng dictionary_type = 4. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `dictionary` (List<Inventory_item_group>) **bắt buộc** — Xem mô tả Inventory_item_group

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi, dữ liệu sẽ được đồng bộ sang AMIS Kế toán. Kết quả trả về qua  callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Inventory_item_group**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| dictionary_type | int | x | 4 |
| inventory_category_id | GUID | x | Id nhóm vật tư |
| inventory_category_code | string | x | Mã nhóm vật tư |
| inventory_category_name | string | x | Tên nhóm vật tư |
| grade | int | | Cấp bậc của từng nhóm (bắt đầu từ 1) |
| is_parent | bool | | Là nhóm cha của nhóm vật tư/hàng hóa khác |
| is_system | bool | | Là Hệ thống |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| parent_id | Guid | | ID của nhóm cha |
| inactive | bool | x | Ngừng theo dõi |
| created_date | string | | Ngày tạo |
| created_by | string | | Người tạo |
| modified_date | string | | Ngày sửa |
| modified_by | string | | Người sửa |
| State | Int | x | Trạng thái bản ghi 1: Thêm |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| cm_id | string | | ID của vật tư kết nối được lấy từ cm |
| description | string | | Mô tả loại hàng hóa |
| misa_code_id | string | | |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "dictionary": [
        {
          "dictionary_type": 4,
          "inventory_category_id": "3bec6b72-be9a-4208-80cb-5e3b6fab162c",
          "inventory_category_code": "nxson_nhom_vt01",
          "inventory_category_name": "Hàng hóa",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6"
        }
      ]
    }
```

### Danh mục › Vật tư hàng hóa — Lấy danh mục Vật tư hàng hóa

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary4)

API lấy danh sách danh mục Vật tư hàng hóa từ hệ thống AMIS Kế toán bằng tham số data_type = 2. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục lấy về: 2 = Vật tư hàng hóa (inventory_item) _vd: 2_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 1000_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi  từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` (Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<Inventory_Item>)  — Xem mô tả Inventory_Item

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Inventory_Item**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| inventory_item_id | Guid | Id vật tư/hàng hóa |
| inventory_item_name | string | Tên vật tư/hàng hóa |
| inventory_item_code | string | Mã vật tư/hàng hóa |
| inventory_item_type | int | Tính chất vật tư/hàng hóa 0 Là Vật tư hàng hóa 1: Là thành phẩm 2: Là dịch vụ 3: Là Nguyên vật liệu |
| description | string | Mô tả vật tư/hàng hóa |
| inventory_item_category_id_list | Guid | Id Nhóm vật tư/hàng hóa (lấy ở API get_dictionary với data_type = 6) |
| inventory_item_category_code_list | string | Mã Nhóm vật tư/hàng hóa (lấy ở API get_dictionary với data_type = 6) |
| inventory_item_category_name_list | string | Tên Nhóm vật tư/hàng hóa (lấy ở API get_dictionary với data_type = 6) |
| branch_id | Guid | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| inactive | bool | Ngừng theo dõi(default: false) |
| is_unit_price_after_tax | bool | Là đơn giá sau thuế |
| purchase_discount_rate | decimal | Tỷ lệ chiết khấu khi mua hàng |
| unit_price | decimal | Đơn giá mua gần nhất |
| sale_price1 | decimal | Đơn giá bán 1 |
| sale_price2 | decimal | Đơn giá bán 2 |
| sale_price3 | decimal | Đơn giá bán 3 |
| fixed_sale_price | decimal | Giá bán cố định |
| import_tax_rate | decimal | Thuế nhập khẩu |
| export_tax_rate | decimal | Thuế xuất khẩu |
| fixed_unit_price | decimal | Đơn giá mua cố định |
| discount_account | string | TK chiết khấu |
| sale_off_account | string | TK Giảm giá hàng bán |
| return_account | string | TK Trả lại hàng bán |
| inventory_account | string | Tài khoản kho |
| cogs_account | string | Tài khoản chi phí |
| sale_account | string | Tài khoản doanh thu |
| allocation_time | int | Số kỳ phân bổ doanh thu |
| allocation_account | string | Tài khoản doanh thu phân bổ |
| purchase_last_unit_price | decimal | Đơn giá mua gần nhất |
| is_edit_multiple | bool | Là chỉnh sửa nhiều |
| created_date | string | Ngày tạo |
| created_by | string | Người tạo |
| modified_date | string | Ngày sửa |
| modified_by | string | Người sửa |
| unit_id | Guid | ID đơn vị tính chính |
| unit_name | string | Tên đơn vị tính chính |
| unit_list | string | Danh sách đơn vị tính |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| allocation_formula | string | Công thức cho số kỳ phân bổ |
| allocation_type | int? | Loại kỳ phân bổ: 0: Số kỳ phân bổ cố định 1: Số kỳ phân bổ trên một đơn vị số lượng |
| back_end_formula | string | Công thức tính số lượng trên chứng từ bán hàng chuyển từ công thức NSD ra để dùng tính toán trên chứng từ bán hàng |
| bar_code | string | Mã vạch (dùng máy đọc mã vạch gí vào phát lên ngay). Khi mua, bán hàng, lại gí vào tự động tìm ra VTHH đó. |
| base_on_formula | int? | Dựa trên cách tính: 1 là Chu vi hình chữ nhật; 2 là Diện tích hình chữ nhật; 3 là Thể tích hình hộp chữ nhật; 4 là Chu vi hình tròn; 5 là Diện tích hình tròn; 6 là Thể tích hình trụ; 0 là Khác |
| crm_category_id | string | Id trên crm của nhóm vật tư |
| crm_id | string | ID của vật tư kết nối được lấy từ crm |
| default_stock_id | Guid? | Kho ngầm định |
| discount_type | int? | Loại chiết khấu (0 = Không chiết khấu; 1 = % chiết khấu; 2 = Số tiền chiết khấu; 3 = Số tiền CK/1 đơn vị SL) |
| front_end_formula | string | Công thức tính số lượng trên chứng từ bán hàng do NSD nhập |
| guaranty_period | string | Thời hạn bảo hành |
| image | string | Hình ảnh |
| inventory_category_special_tax_id | Guid? | Nhóm HHDV chịu thuế tiêu thụ đặc biệt |
| inventory_item_source | string | Nguồn gốc hàng hóa |
| is_allow_duplicate_serial_number | bool? | Cho phép trùng mã quy cách hay không: nếu có một mã quy cách không cho phép trùng thì sẽ cập nhật = false, ngược lại = true |
| is_follow_serial_number | bool? | Theo dõi theo mã quy cách |
| is_system | bool? | Là hệ thống |
| minimum_stock | decimal | Số lượng tồn tối thiểu |
| purchase_description | string | Diễn giải khi mua |
| purchase_fixed_unit_price_list | string | Danh sách đơn giá mua cố định |
| sale_description | string | Diễn giải khi bán |
| specificity | string | |
| ta_career_group_id | int? | Nhóm ngành nghề tính thuế trực tiếp trên doanh thu |
| tax_rate | decimal | Thuế suất GTGT: 0 = 0%; 5 = 5%; 10 = 10%; -1 = KCT |
| inventory_item_unit_convert | List | Danh sách đơn vị chuyển đổi |

**Body ví dụ**
```json
{
  "data_type": 2,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

### Danh mục › Vật tư hàng hóa — Đẩy (tạo mới) danh mục Vật tư hàng hóa

`POST /amiskt/v1/save_dictionary`  (item=postamisktv1savedictionary2)

API đẩy (tạo mới) danh mục
 Vật tư hàng hóa từ hệ thống ERP lên AMIS Kế toán bằng
 dictionary_type = 3. Hoạt động theo luồng bất đồng
 bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về
 callback.
Headers bắt
 buộc:
- ClientID — Client ID được MISA cấp
 khi đăng ký tích hợp
- X-MISA-AccessToken — access_token
 lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `dictionary` (List<Inventory_Item>) **bắt buộc** — Xem mô tả Inventory_Item

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi, dữ liệu sẽ được đồng bộ sang AMIS Kế toán. Kết quả trả về qua  callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Inventory_Item**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| dictionary_type | int | x | 3 |
| inventory_item_id | Guid | x | Id vật tư/hàng hóa |
| inventory_item_name | string | x | Tên vật tư/hàng hóa |
| inventory_item_code | string | x | Mã vật tư/hàng hóa |
| inventory_item_type | int | x | Tính chất vật tư/hàng hóa 0 Là Vật tư hàng hóa 1: Là thành phẩm 2: Là dịch vụ 3: Là Nguyên vật liệu |
| description | string | x | Mô tả vật tư/hàng hóa |
| inventory_item_category_id_list | Guid | | Id Nhóm vật tư/hàng hóa (lấy ở API get_dictionary với data_type = 6) |
| inventory_item_category_code_list | string | | Mã Nhóm vật tư/hàng hóa (lấy ở API get_dictionary với data_type = 6) |
| inventory_item_category_name_list | string | | Tên Nhóm vật tư/hàng hóa (lấy ở API get_dictionary với data_type = 6) |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| inactive | bool | | Ngừng theo dõi(default: false) |
| is_unit_price_after_tax | bool | | Là đơn giá sau thuế |
| purchase_discount_rate | decimal | | Tỷ lệ chiết khấu khi mua hàng |
| unit_price | decimal | | Đơn giá mua gần nhất |
| sale_price1 | decimal | | Đơn giá bán 1 |
| sale_price2 | decimal | | Đơn giá bán 2 |
| sale_price3 | decimal | | Đơn giá bán 3 |
| fixed_sale_price | decimal | | Giá bán cố định |
| import_tax_rate | decimal | | Thuế nhập khẩu |
| export_tax_rate | decimal | | Thuế xuất khẩu |
| fixed_unit_price | decimal | | Đơn giá mua cố định |
| discount_account | string | | TK chiết khấu |
| sale_off_account | string | | TK Giảm giá hàng bán |
| return_account | string | | TK Trả lại hàng bán |
| inventory_account | string | | Tài khoản kho |
| cogs_account | string | | Tài khoản chi phí |
| sale_account | string | | Tài khoản doanh thu |
| allocation_time | int | | Số kỳ phân bổ doanh thu |
| allocation_account | string | | Tài khoản doanh thu phân bổ |
| purchase_last_unit_price | decimal | | Đơn giá mua gần nhất |
| is_edit_multiple | bool | | Là chỉnh sửa nhiều |
| created_date | string | | Ngày tạo |
| created_by | string | | Người tạo |
| modified_date | string | | Ngày sửa |
| modified_by | string | | Người sửa |
| unit_id | Guid | | ID đơn vị tính chính |
| unit_name | string | | Tên đơn vị tính chính |
| unit_list | string | | Danh sách đơn vị tính |
| State | Int | x | Trạng thái bản ghi 1: Thêm |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| allocation_formula | string | | Công thức cho số kỳ phân bổ |
| allocation_type | int? | | Loại kỳ phân bổ: 0: Số kỳ phân bổ cố định 1: Số kỳ phân bổ trên một đơn vị số lượng |
| back_end_formula | string | | Công thức tính số lượng trên chứng từ bán hàng chuyển từ công thức NSD ra để dùng tính toán trên chứng từ bán hàng |
| bar_code | string | | Mã vạch (dùng máy đọc mã vạch gí vào phát lên ngay). Khi mua, bán hàng, lại gí vào tự động tìm ra VTHH đó. |
| base_on_formula | int? | | Dựa trên cách tính: 1 là Chu vi hình chữ nhật; 2 là Diện tích hình chữ nhật; 3 là Thể tích hình hộp chữ nhật; 4 là Chu vi hình tròn; 5 là Diện tích hình tròn; 6 là Thể tích hình trụ; 0 là Khác |
| crm_category_id | string | | Id trên crm của nhóm vật tư |
| crm_id | string | | ID của vật tư kết nối được lấy từ crm |
| default_stock_id | Guid? | | Kho ngầm định |
| discount_type | int? | | Loại chiết khấu (0 = Không chiết khấu; 1 = % chiết khấu; 2 = Số tiền chiết khấu; 3 = Số tiền CK/1 đơn vị SL) |
| front_end_formula | string | | Công thức tính số lượng trên chứng từ bán hàng do NSD nhập |
| guaranty_period | string | | Thời hạn bảo hành |
| image | string | | Hình ảnh |
| inventory_category_special_tax_id | Guid? | | Nhóm HHDV chịu thuế tiêu thụ đặc biệt |
| inventory_item_source | string | | Nguồn gốc hàng hóa |
| is_allow_duplicate_serial_number | bool? | | Cho phép trùng mã quy cách hay không: nếu có một mã quy cách không cho phép trùng thì sẽ cập nhật = false, ngược lại = true |
| is_follow_serial_number | bool? | | Theo dõi theo mã quy cách |
| is_system | bool? | | Là hệ thống |
| minimum_stock | decimal | | Số lượng tồn tối thiểu |
| purchase_description | string | | Diễn giải khi mua |
| purchase_fixed_unit_price_list | string | | Danh sách đơn giá mua cố định |
| sale_description | string | | Diễn giải khi bán |
| specificity | string | | |
| ta_career_group_id | int? | | Nhóm ngành nghề tính thuế trực tiếp trên doanh thu |
| tax_rate | decimal | | Thuế suất GTGT: 0 = 0%; 5 = 5%; 10 = 10%; -1 = KCT |
| inventory_item_unit_convert | List | | Danh sách đơn vị chuyển đổi |

**Body ví dụ**
```json
{
	"org_company_code": "{{org_company_code}}",
	"dictionary": [
		{
			"branch_id": "1f226249-bd04-4ac4-bbc9-64a8651356b8",
			"dictionary_type": "3",
			"inventory_item_id": "407a59ed-000f-413b-9c17-94f28224f305",
			"inventory_item_code": "71000008",
			"inventory_item_name": "Hệ  trượt SS02 dài 4m gồm  2 bảng trên ray trượt mỗi bảng kt 1.000x2.000,  T2.",
			"inventory_item_type": 0,
			"unit_name": "Chiếc",
			"State": "1"
		},
		{
			"branch_id": "1f226249-bd04-4ac4-bbc9-64a8651356b8",
			"dictionary_type": "3",
			"inventory_item_id": "12c1e4fb-b680-4b32-b9a9-7db0f8dbc937",
			"inventory_item_code": "7002171",
			"inventory_item_name": "Mositech SS03_ Bảng trượt ngang dài 3,8m gồm 2 bảng F41K1210X200 Cố định, 2 bảng F42K1209X200 trượt, hệ có con sơn",
			"inventory_item_type": 0,
			"unit_name": "Bộ",
			"State": "1"
		}
	]
}
```

### Danh mục › Nhóm đối tượng — Đẩy (tạo mới) danh mục Nhóm đối tượng

`POST /amiskt/v1/save_dictionary`  (item=postamisktv1savedictionary7)

API đẩy (tạo mới) danh mục Nhóm đối tượng từ hệ thống ERP lên AMIS Kế toán bằng dictionary_type = 2. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `dictionary` (object[]) **bắt buộc** — Danh sách danh mục cần đẩy (Nhóm đối tượng) _vd: Xem
    BodyExample_
  - `dictionary_type` (int) **bắt buộc** — Loại  danh mục đẩy lên: 2 = Nhóm đối tượng (account_object_group) _vd: 2_
  - `account_object_group_id` (Guid) **bắt buộc** — ID nhóm đối tượng _vd: 00000000-0000-0000-0000-000000000001_
  - `account_object_group_code` (string) **bắt buộc** — Mã nhóm đối tượng _vd: NHOMKH1_
  - `account_object_group_name` (string) **bắt buộc** — Tên nhóm đối tượng _vd: Nhóm khách hàng 1_
  - `grade` (int)  — Cấp bậc của từng  nhóm (bắt đầu từ 1) _vd: 1_
  - `sort_order` (int)  — Số thứ tự _vd: 1_
  - `is_parent` (bool)  — Là chỉ mục  cha _vd: false_
  - `is_system` (bool)  — Là hệ  thống _vd: false_
  - `branch_id` (Guid) **bắt buộc** — Mã chi  nhánh (lấy từ API get_dictionary data_type=6) _vd: 00000000-0000-0000-0000-000000000001_
  - `inactive` (bool) **bắt buộc** — Ngừng theo  dõi (default: false) _vd: false_
  - `created_date` (string)  — Ngày  tạo _vd: 2026-01-01T00:00:00_
  - `modified_date` (string)  — Ngày  sửa _vd: 2026-01-01T00:00:00_
  - `state` (int) **bắt buộc** — Trạng thái bản  ghi: 1 = Thêm _vd: 1_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi, dữ liệu sẽ được đồng bộ sang AMIS Kế toán. Kết quả trả về qua  callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Account_Object_Group**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| dictionary_type | int | x | 2 |
| account_object_group_id | Guid | x | ID Nhóm đối tượng |
| account_object_group_code | String | x | Mã Nhóm đối tượng |
| account_object_group_name | String | x | Tên Nhóm đối tượng |
| grade | int | | Cấp bậc của từng nhóm (bắt đầu từ 1) |
| sort_order | int | | Số thứ tự |
| is_parent | bool | | Là chỉ mục cha |
| is_system | bool | | Là Hệ thống |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| inactive | bool | x | Ngừng theo dõi (default: false) |
| created_date | string | | Ngày tạo |
| created_by | string | | Người tạo |
| modified_date | string | | Ngày sửa |
| modified_by | string | | Người sửa |
| State | Int | x | Trạng thái bản ghi 1: Thêm |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| crm_id | string | | ID của vật tư kết nối được lấy từ crm |
| description | string | | Diễn giải |
| misa_code_id | string | | |
| parent_id | Guid? | | |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "dictionary": [
        {
          "dictionary_type": "2",
          "account_object_type": 1,
          "branch_id": "1f226249-bd04-4ac4-bbc9-64a8651356b8",
          "account_object_group_id": "01edf528-4945-4e49-bb63-ffac9ca8c5a2",
          "account_object_group_code": "nxson 1",
          "account_object_group_name": "Nhà cung cấp",
          "inactive": false,
          "State": 1
        }
      ]
    }
```

### Danh mục › Đối tượng — Lấy danh mục Đối tượng

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary8)

API lấy danh sách danh mục Đối tượng từ hệ thống AMIS Kế toán bằng tham số data_type = 1. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục lấy về: 1 = Đối tượng (account_object) _vd: 1_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 1000_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi  từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` (Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<Account_object>)  — Danh sách dữ liệu trả về - Xem mô tả Account_object

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Account_object**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| gender | int | Giới tính 0: nữ 1: nam |
| number_of_dependent | int | default: 0 |
| account_object_type | int | 0: là tổ chức 1: là cá nhân |
| is_vendor | bool | Là nhà cung cấp .(Default: false) |
| is_customer | Bool | Là khách hàng .(Default: false) |
| is_employee | Bool | Là nhân viên .(Default: false) |
| organization_unit_id | Guid | Bắt buộc với is_employee = true (lấy ở API get_dictionary với data_type = 6) |
| inactive | Bool | Ngừng theo dõi |
| agreement_salary | decimal | Lương thoả thuận.(defaul: 0.0) Dành cho nhân viên (is_employee: true) |
| salary_coefficient | decimal | Hệ số lương Defaul: 0.0 |
| insurance_salary | decimal | Lương đóng bảo hiểm(defaul: 0.0) |
| maximize_debt_amount | decimal | Số nợ tối đa.(defaul: 0.0) |
| account_object_id | Guid | Id đối tượng |
| account_object_code | String | Mã đối tương |
| account_object_name | String | Tên đối tượng |
| address | String | Địa chỉ |
| country | String | Quốc gia |
| company_tax_code | String | MST |
| is_same_address | Bool | Cùng địa chỉ với địa chỉ giao hàng địa chỉ khách hàng |
| account_object_group_id_list | Guid | Id của nhóm KH/NCC |
| account_object_group_code_list | string | Code của nhóm KH/NCC |
| account_object_group_name_list | string | Tên của nhóm KH/NCC |
| branch_id | Guid | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| is_remind_debt | Bool | Tắt/bật tính năng nhắc nợ tự động |
| created_date | string | Ngày tạo |
| created_by | string | Người tạo |
| modified_date | string | Ngày sửa |
| modified_by | string | Người sửa |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| account_object_bank_account | string | Lưu thông tin các tài khoản ngân hàng của nhà cung cấp, khách hàng. Cấu trúc: bank_account_number: Tài khoản; bank_name: Tên ngân hàng; bank_branch_name: Chi nhánh; provin_or_city: Tỉnh, TP của ngân hàng; sort_order: Số thứ tự |
| account_object_shipping_address | string | Địa điểm giao hàng, có cú pháp shipping_address, sort_order. Dòng đầu tiên được cập nhật lên thông tin trường shipping_address |
| bank_account | string | Tài khoản ngân hàng (là số tài khoản cá nhân nếu là nhân viên) |
| bank_branch_name | string | Chi nhánh tài khoản ngân hàng |
| bank_name | string | Tên ngân hàng |
| bank_province_or_city | string | Tỉnh/Thành phố nơi mở tài khoản ngân hàng |
| birth_date | DateTime? | Ngày sinh |
| birth_place | string | Nơi sinh |
| crm_group_id | string | Id của nhóm khách hàng trên crm |
| crm_id | string | ID của vật tư kết nối được lấy từ crm |
| debt_amount | decimal | Công nợ khách hàng/nhà cung cấp |
| description | string | |
| district | string | Quận/Huyện |
| due_time | int? | Hạn nợ (số ngày được nợ) |
| einvoice_contact_email | string | Email người nhận hóa đơn điện tử |
| einvoice_contact_mobile | string | Mobile người nhận hóa đơn điện tử |
| einvoice_contact_name | string | Người nhận hóa đơn điện tử |
| email_address | string | Địa chỉ Email của tổ chức |
| employee_id | Guid? | |
| fax | string | Fax |
| identification_number | string | Số CMTND của người liên hệ |
| is_convert | bool? | Thuộc hệ thống |
| issue_by | string | Nơi cấp CMTND người liên hệ |
| issue_date | DateTime? | Ngày cấp CMTND người liên hệ |
| legal_representative | string | Người đại diện theo pháp luật |
| mobile | string | Số điện thoại di động |
| organization_unit_name | string | |
| other_contact_mobile | string | Số điện thoại di động khác của người liên hệ |
| pay_account | string | Tài khoản phải trả |
| payment_term_id | Guid? | Điều khoản thanh toán |
| prefix | string | Xưng hô |
| province_or_city | string | Tỉnh/Thành phố |
| receiptable_debt_amount | decimal | |
| receive_account | string | Tài khoản phải thu |
| shipping_address | string | |
| tel | string | Số điện thoại cố định |
| ward_or_commune | string | Phường/Xã |
| website | string | Website |
| contact_address | string | Địa chỉ người liên hệ |
| contact_email | string | Email người liên hệ |
| contact_fixed_tel | string | Điện thoại cố định người liên hệ |
| contact_mobile | string | Số điện thoại di động của người liên hệ |
| contact_name | string | Tên người liên hệ |
| contact_title | string | Chức vụ người liên hệ (nếu đối tượng là nhân viên thì đây là chức vụ mặc định của nhân viên) |

**Body ví dụ**
```json
{
  "data_type": 1,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

### Danh mục › Đối tượng — Đẩy (tạo mới) danh mục Đối tượng

`POST /amiskt/v1/save_dictionary`  (item=postamisktv1savedictionary)

API đẩy (tạo mới) danh mục Đối tượng từ hệ thống ERP lên AMIS Kế toán bằng dictionary_type = 1. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `dictionary` (List<Account_object>)  — Xem mô tả Account_object

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi, dữ liệu sẽ được đồng bộ sang AMIS Kế toán. Kết quả trả về qua  callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Account_object**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| dictionary_type | int | x | 1 |
| gender | int | x | Giới tính 0: nữ 1: nam |
| number_of_dependent | int | | default: 0 |
| account_object_type | int | x | 0: là tổ chức 1: là cá nhân |
| is_vendor | bool | x | Là nhà cung cấp .(Default: false) |
| is_customer | Bool | x | Là khách hàng .(Default: false) |
| is_employee | Bool | x | Là nhân viên .(Default: false) |
| organization_unit_id | Guid | x | Bắt buộc với is_employee = true (lấy ở API get_dictionary với data_type = 6) |
| inactive | Bool | x | Ngừng theo dõi |
| agreement_salary | decimal | | Lương thoả thuận.(defaul: 0.0) Dành cho nhân viên (is_employee: true) |
| salary_coefficient | decimal | | Hệ số lương Defaul: 0.0 |
| insurance_salary | decimal | | Lương đóng bảo hiểm(defaul: 0.0) |
| maximize_debt_amount | decimal | | Số nợ tối đa.(defaul: 0.0) |
| account_object_id | Guid | x | Id đối tượng |
| account_object_code | String | x | Mã đối tương |
| account_object_name | String | x | Tên đối tượng |
| address | String | | Địa chỉ |
| country | String | | Quốc gia |
| company_tax_code | String | | MST |
| is_same_address | Bool | | Cùng địa chỉ với địa chỉ giao hàng địa chỉ khách hàng |
| account_object_group_id_list | Guid | | Id của nhóm KH/NCC |
| account_object_group_code_list | string | | Code của nhóm KH/NCC |
| account_object_group_name_list | string | | Tên của nhóm KH/NCC |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| is_remind_debt | Bool | | Tắt/bật tính năng nhắc nợ tự động |
| created_date | string | | Ngày tạo |
| created_by | string | | Người tạo |
| modified_date | string | | Ngày sửa |
| modified_by | string | | Người sửa |
| State | Int | x | Trạng thái bản ghi 1: Thêm |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_object_bank_account | string | | Lưu thông tin các tài khoản ngân hàng của nhà cung cấp, khách hàng. Cấu trúc: bank_account_number: Tài khoản; bank_name: Tên ngân hàng; bank_branch_name: Chi nhánh; provin_or_city: Tỉnh, TP của ngân hàng; sort_order: Số thứ tự |
| account_object_shipping_address | string | | Địa điểm giao hàng, có cú pháp shipping_address, sort_order. Dòng đầu tiên được cập nhật lên thông tin trường shipping_address |
| bank_account | string | | Tài khoản ngân hàng (là số tài khoản cá nhân nếu là nhân viên) |
| bank_branch_name | string | | Chi nhánh tài khoản ngân hàng |
| bank_name | string | | Tên ngân hàng |
| bank_province_or_city | string | | Tỉnh/Thành phố nơi mở tài khoản ngân hàng |
| birth_date | DateTime? | | Ngày sinh |
| birth_place | string | | Nơi sinh |
| crm_group_id | string | | Id của nhóm khách hàng trên crm |
| crm_id | string | | ID của vật tư kết nối được lấy từ crm |
| debt_amount | decimal | | Công nợ khách hàng/nhà cung cấp |
| description | string | | |
| district | string | | Quận/Huyện |
| due_time | int? | | Hạn nợ (số ngày được nợ) |
| einvoice_contact_email | string | | Email người nhận hóa đơn điện tử |
| einvoice_contact_mobile | string | | Mobile người nhận hóa đơn điện tử |
| einvoice_contact_name | string | | Người nhận hóa đơn điện tử |
| email_address | string | | Địa chỉ Email của tổ chức |
| employee_id | Guid? | | |
| fax | string | | Fax |
| identification_number | string | | Số CMTND của người liên hệ |
| is_convert | bool? | | Thuộc hệ thống |
| issue_by | string | | Nơi cấp CMTND người liên hệ |
| issue_date | DateTime? | | Ngày cấp CMTND người liên hệ |
| legal_representative | string | | Người đại diện theo pháp luật |
| mobile | string | | Số điện thoại di động |
| organization_unit_name | string | | |
| other_contact_mobile | string | | Số điện thoại di động khác của người liên hệ |
| pay_account | string | | Tài khoản phải trả |
| payment_term_id | Guid? | | Điều khoản thanh toán |
| prefix | string | | Xưng hô |
| province_or_city | string | | Tỉnh/Thành phố |
| receiptable_debt_amount | decimal | | |
| receive_account | string | | Tài khoản phải thu |
| shipping_address | string | | |
| tel | string | | Số điện thoại cố định |
| ward_or_commune | string | | Phường/Xã |
| website | string | | Website |
| contact_address | string | | Địa chỉ người liên hệ |
| contact_email | string | | Email người liên hệ |
| contact_fixed_tel | string | | Điện thoại cố định người liên hệ |
| contact_mobile | string | | Số điện thoại di động của người liên hệ |
| contact_name | string | | Tên người liên hệ |
| contact_title | string | | Chức vụ người liên hệ (nếu đối tượng là nhân viên thì đây là chức vụ mặc định của nhân viên) |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "dictionary": [
        {
          "branch_id": "aa7cc812-c271-4a7a-bb01-169a9ffad5a0",
          "account_object_type": 1,
          "dictionary_type": 1,
          "account_object_id": "e1eede8a-1353-4845-a046-e079dba59073",
          "account_object_name": "nguyễn xuân sơn 3",
          "account_object_group_code_list": "nxson 1",
          "gender": 1,
          "company_tax_code": "",
          "inactive": false,
          "is_vendor": false,
          "is_customer": true,
          "is_employee": false,
          "address": "34 Trần Hưng Đạo, Quận 1",
          "State": 1
        }
      ]
    }
```

### Danh mục › Cơ cấu tổ chức — Lấy danh mục Cơ cấu tổ chức

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary10)

API lấy danh sách danh mục Cơ cấu tổ chức từ hệ thống AMIS Kế toán bằng tham số data_type = 6. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục lấy về: 6 = Cơ cấu tổ chức (organization_unit) _vd: 6_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 1000_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi  từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` (Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<OrganizationUnit>)  — Xem mô tả OrganizationUnit

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin OrganizationUnit**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| organization_unit_id | Guid | ID cơ cấu tổ chức |
| organization_unit_code | string | Mã cơ cấu tổ chức |
| organization_unit_name | string | Tên cơ cấu tổ chức |
| parent_id | Guid | ID cơ cấu tổ chức cha (là organization_unit_id ở mức cao hơn, bắt buộc khi organization_unit_type_id <> 1) |
| organization_unit_type_id | int | Cấp độ của tổ chức 1: Tổng công ty/công ty 2: Công ty con/chi nhánh 4: Phòng ban |
| branch_id | Guid | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |

**Body ví dụ**
```json
{
  "data_type": 6,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

### Danh mục › Khoản mục chi phí — Lấy danh mục Khoản mục chi phí

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary3)

API lấy danh sách danh mục Khoản mục chi phí từ hệ thống AMIS Kế toán bằng tham số data_type = 9. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục lấy về: 9 = Khoản mục chi phí (expense_item) _vd: 9_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 1000_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi  từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` (Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<Expense_item>)  — Xem mô tả Expense_item

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Expense_item**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| expense_item_id | Guid | Id khoản mục chi phí |
| expense_item_code | String | Mã khoản mục chi phí |
| expense_item_name | String | Tên khoản mục chi phí |
| description | String | Diễn giải khoản mục chi phí |
| inactive | Bool | Trạng thái Ngừng sử dụng |
| grade | Integer | Cấp độ |
| is_parent | Bool | Là khoản mục cha? |
| parent_id | String | ID khoản mục cha |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| created_by | string | |
| created_date | DateTime? | |
| is_system | bool? | Thuộc hệ thống |
| misa_code_id | string | |
| modified_by | string | |
| modified_date | DateTime? | |

**Body ví dụ**
```json
{
  "data_type": 9,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

### Danh mục › Khoản mục chi phí — Đẩy (tạo mới) danh mục Khoản mục chi phí

`POST /amiskt/v1/save_dictionary`  (item=postamisktv1savedictionary3)

API đẩy (tạo mới) danh mục Khoản mục chi phí từ hệ thống ERP lên AMIS Kế toán bằng dictionary_type = 9. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `dictionary` (List<Expense_item>) **bắt buộc** — Xem mô tả Expense_item

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi, dữ liệu sẽ được đồng bộ sang AMIS Kế toán. Kết quả trả về qua  callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Expense_item**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| dictionary_type | Integer | x | 9 |
| expense_item_id | Guid | x | Id khoản mục chi phí |
| expense_item_code | String | x | Mã khoản mục chi phí |
| expense_item_name | String | x | Tên khoản mục chi phí |
| description | String | x | Diễn giải khoản mục chi phí |
| inactive | Bool | x | Trạng thái Ngừng sử dụng |
| grade | Integer | | Cấp độ |
| is_parent | Bool | | Là khoản mục cha? |
| parent_id | String | | ID khoản mục cha |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| created_by | string | | |
| created_date | DateTime? | | |
| is_system | bool? | | Thuộc hệ thống |
| misa_code_id | string | | |
| modified_by | string | | |
| modified_date | DateTime? | | |

**Body ví dụ**
```json
{
        "org_company_code": "{org_company_code}",
        "dictionary": [
            {
                "dictionary_type": 9
            }
        ]
    }
```

### Danh mục › Kho — Lấy danh mục Kho

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary7)

API lấy danh sách danh mục Kho từ hệ thống AMIS Kế toán bằng tham số data_type = 3. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục lấy về: 3 = Kho (stock) _vd: 3_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 1000_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi  từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` (Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<Stock>)  — Xem mô tả Stock

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Stock**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| stock_id | Guid | Id kho |
| stock_code | string | Mã kho |
| stock_name | string | Tên kho |
| branch_id | Guid | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| inactive | bool | Ngừng theo dõi |
| created_date | string | Ngày tạo |
| created_by | string | Người tạo |
| modified_date | string | Ngày sửa |
| modified_by | string | Người sửa |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| description | string | Diễn giải |
| inventory_account | string | |

**Body ví dụ**
```json
{
  "data_type": 3,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

### Danh mục › Kho — Đẩy (tạo mới) danh mục Kho

`POST /amiskt/v1/save_dictionary`  (item=postamisktv1savedictionary8)

API đẩy (tạo mới) danh mục Kho từ hệ thống ERP lên AMIS Kế toán bằng dictionary_type = 5. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `dictionary` (List<Stock>) **bắt buộc** — Xem mô tả Stock

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi, dữ liệu sẽ được đồng bộ sang AMIS Kế toán. Kết quả trả về qua  callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Stock**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| dictionary_type | int | x | 5 (chỉ sử dụng khi call api save_dictionary) |
| stock_id | Guid | x | Id kho |
| stock_code | string | x | Mã kho |
| stock_name | string | x | Tên kho |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| inactive | bool | x | Ngừng theo dõi |
| created_date | string | | Ngày tạo |
| created_by | string | | Người tạo |
| modified_date | string | | Ngày sửa |
| modified_by | string | | Người sửa |
| State | Int | x | Trạng thái bản ghi 1: Thêm |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| description | string | | Diễn giải |
| inventory_account | string | | |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "dictionary": [
        {
          "dictionary_type": 5,
          "stock_id": "a86fded4-de72-4d97-bee5-057eea6feae1",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "inactive": false,
          "stock_code": "nxson_makho2",
          "stock_name": "nxson tên kho thêm mới",
          "description": "địa chỉ kho 2",
          "inventory_account": "151",
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn"
        }
      ]
    }
```

### Danh mục › Tài khoản ngân hàng — Lấy danh mục Tài khoản ngân hàng

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary6)

API lấy danh sách danh mục Tài khoản ngân hàng từ hệ thống AMIS Kế toán bằng tham số data_type = 8. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục lấy về: 8 = Tài khoản ngân hàng (bank) _vd: 8_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 1000_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi  từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` (Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<Bank_account>)  — Xem mô tả Bank_account

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Bank_account**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| bank_account_id | Guid | Id tài khoản ngân hàng |
| bank_account_number | string | Số tài khoản ngân hàng |
| account_holder | string | chủ tài khoản |
| province_or_city | string | Tỉnh/thành phố |
| address | string | Địa chỉ trụ sở |
| bank_id | Guid | Id ngân hàng |
| bank_name | string | Tên ngân hàng |
| bank_branch_name | string | Chi nhánh |
| branch_id | Guid | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| inactive | bool | Ngừng theo dõi |
| created_date | string | Ngày tạo |
| created_by | string | Người tạo |
| modified_date | string | Ngày sửa |
| modified_by | string | Người sửa |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| bank_code | string | Code ngân hàng |
| description | string | Diễn giải |
| full_text_account | string | Chứa thông tin tài khoản ngân hàng dạng: Tài khoản ngân hàng - Tên viết tắt ngân hàng |
| ebank_code | string | Code ebank |

**Body ví dụ**
```json
{
  "data_type": 8,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

### Danh mục › Tài khoản ngân hàng — Đẩy (tạo mới) danh mục Tài khoản ngân hàng

`POST /amiskt/v1/save_dictionary`  (item=postamisktv1savedictionary5)

API đẩy (tạo mới) danh mục Tài khoản ngân hàng từ hệ thống ERP lên AMIS Kế toán bằng dictionary_type = 7. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `dictionary` (List<Bank_account>) **bắt buộc** — Xem mô tả Bank_account

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi, dữ liệu sẽ được đồng bộ sang AMIS Kế toán. Kết quả trả về qua  callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Bank_account**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| dictionary_type | int | x | 7 (chỉ sử dụng khi call api save_dictionary) |
| bank_account_id | Guid | x | Id tài khoản ngân hàng |
| bank_account_number | string | x | Số tài khoản ngân hàng |
| account_holder | string | | chủ tài khoản |
| province_or_city | string | | Tỉnh/thành phố |
| address | string | | Địa chỉ trụ sở |
| bank_id | Guid | | Id ngân hàng |
| bank_name | string | x | Tên ngân hàng |
| bank_branch_name | string | | Chi nhánh |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| inactive | bool | | Ngừng theo dõi |
| created_date | string | | Ngày tạo |
| created_by | string | | Người tạo |
| modified_date | string | | Ngày sửa |
| modified_by | string | | Người sửa |
| State | Int | x | Trạng thái bản ghi 1: Thêm |

**Thông tin khác**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| bank_code | string | | Code ngân hàng |
| description | string | | Diễn giải |
| full_text_account | string | | Chứa thông tin tài khoản ngân hàng dạng: Tài khoản ngân hàng - Tên viết tắt ngân hàng |
| ebank_code | string | | Code ebank |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "dictionary": [
        {
          "dictionary_type": 7,
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "bank_account_id": "ec6f6020-40d2-4496-9fb0-846e63f9a315",
          "bank_account_number": "02200",
          "bank_branch_name": "acb",
          "account_holder": "nxson - chủ tk",
          "address": "địa chỉ nơi mở",
          "bank_id": "",
          "bank_name": "",
          "bank_code": "",
          "description": "diễn giải",
          "province_or_city": "",
          "full_text_account": "",
          "ebank_code": ""
        }
      ]
    }
```

### Danh mục › Hệ thống tài khoản — Lấy danh mục Hệ thống tài khoản

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary2)

API lấy danh sách danh mục Hệ thống tài khoản từ hệ thống AMIS Kế toán bằng tham số data_type = 5. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục lấy về: 5 = Hệ thống tài khoản (account) _vd: 5_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 1000_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi  từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` (Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<Account>)  — Xem mô tả Account

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Account**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| account_id | Guid | ID tài khoản |
| account_number | String | Số tài khoản |
| account_name | String | Tên tài khoản |
| parent_id | Guid | ID tài khoản cha |

**Body ví dụ**
```json
{
  "data_type": 5,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

### Danh mục › Đơn vị tính — Lấy danh mục Đơn vị tính

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary9)

API lấy danh sách danh mục Đơn vị tính từ hệ thống AMIS Kế toán bằng tham số data_type = 4. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục lấy về: 4 = Đơn vị tính (unit) _vd: 4_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 1000_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi  từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` (Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<Unit>)  — Xem mô tả Unit

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Unit**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| dictionary_type | int | 6 (chỉ sử dụng khi call api save_dictionary) |
| unit_id | Guid | Id đơn vị tính |
| unit_name | string | Tên đơn vị tính |
| inactive | bool | Ngừng theo dõi |
| description | string | Ghi chú/ diễn giải |
| branch_id | Guid | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| created_date | string | Ngày tạo |
| created_by | string | Người tạo |
| modified_date | string | Ngày sửa |
| modified_by | string | Người sửa |
| State | Int | Trạng thái bản ghi 1: Thêm |

**Body ví dụ**
```json
{
  "data_type": 4,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

### Danh mục › Đơn vị tính — Đẩy (tạo mới) danh mục Đơn vị tính

`POST /amiskt/v1/save_dictionary`  (item=postamisktv1savedictionary6)

API đẩy (tạo mới) danh mục Đơn vị tính từ hệ thống ERP lên AMIS Kế toán bằng dictionary_type = 6. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `dictionary` (List<Unit>) **bắt buộc** — Xem mô tả Unit

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi, dữ liệu sẽ được đồng bộ sang AMIS Kế toán. Kết quả trả về qua  callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Mô tả thông tin Unit**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| dictionary_type | int | x | 6 (chỉ sử dụng khi call api save_dictionary) |
| unit_id | Guid | x | Id đơn vị tính |
| unit_name | string | x | Tên đơn vị tính |
| inactive | bool | x | Ngừng theo dõi |
| description | string | | Ghi chú/ diễn giải |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| created_date | string | | Ngày tạo |
| created_by | string | | Người tạo |
| modified_date | string | | Ngày sửa |
| modified_by | string | | Người sửa |
| State | Int | x | Trạng thái bản ghi 1: Thêm |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "dictionary": [
        {
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "dictionary_type": 6,
          "unit_id": "f86fded4-de72-4d97-bee5-057eea6feae2",
          "unit_name": "nxson_dvt 2",
          "description": "diễn giải đơn vị tính",
          "inactive": true,
          "created_by": "",
          "created_date": "",
          "modified_by": "",
          "modified_date": ""
        }
      ]
    }
```

### Danh mục › Điều khoản thanh toán — Lấy danh mục điều khoản thanh toán

`POST /amiskt/v1/get_dictionary`  (item=postamisktv1getdictionary)

API lấy danh sách danh mục điều khoản thanh toán từ hệ thống AMIS Kế toán bằng tham số data_type = 11. Hỗ trợ phân trang (skip/take) và lọc theo last_sync_time.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (string) **bắt buộc** — Loại danh mục lấy về: 11 = điều khoản thanh toán _vd: 11_
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua (phân trang) _vd: 0_
- `take` (int) **bắt buộc** — Số lượng lấy về _vd: 100_
- `last_sync_time` (string)  — Truyền thêm mốc thời gian để chỉ lấy những danh mục thay đổi từ thời điểm trả về trước _vd: 2026-01-01T00:00:00_
- `branch_id` (Guid)  — ID chi nhánh (Lấy từ API lấy danh mục cơ cấu tổ chức)

**Response**

- `Success` (bool) **bắt buộc** — true = thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (List<payment_term>)  — Xem mô tả payment_term

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi API.
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token

**Mô tả thông tin payment_term**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| payment_term_id | Guid | id |
| payment_term_code | string | Mã điều khoản thanh toán |
| payment_term_name | string | Tên điều khoản thanh toán |
| due_time | decimal | Số ngày được nợ |
| discount_time | decimal | Thời gian hưởng chiết khấu |
| | | |

**Body ví dụ**
```json
{
  "data_type": 11,
  "skip": 0,
  "take": 1000,
  "last_sync_time": null,
  "branch_id": null
}
```

## Callback

### Callback — Xây dựng callback

`POST /route_callback`  (item=postroutecallback)

Hàm Callback api là một hàm được hosting ở phía ứng dụng của đối tác, AMIS Kế toán sẽ gọi vào hàm này để trả kết quả thực thi từ các hàm được gọi bất đồng bộ trên api kết nối (các hàm hỗ trợ được mô tả theo enum voucher_type). Đây là một hàm có phương thức là POST, input và output phải được thi công theo chuẩn đầu vào, đầu ra của MISA như mô tả phía dưới đây.
Lưu ý: Đây là tài liệu hướng dẫn xây dựng callback phía đơn vị, không phải mô tả api trên hệ thống Amis kế toán DN


**Mô tả thông tin callback**

1. Input: 
 {
 "success": true,
 "app_id": "0e0a14cf-9e4b-4af9-875b-c490f34a581b",
 "error_code": "",
 "error_message": "",
 "signature": "25a0a9d4cfb4d8b3a57de94ca5970a88e15cacf8ea9d3a905ae4cddeda008cdc",
 "data_type": 1,
 "org_company_code": "congtydemoketnoiact",
 "data": "[{\"org_refid\":\"AB80B9D2-9747-4583-AA60-8286244ECA49\",\"success\":false,\"error_code\":\"IsCreatedVoucher\",\"error_message\":\"Đã sinh chứng từ kế toán, không thể cập nhật được.\",\"session_id\":\"d9a9a4c9-2408-472d-af9a-bb9a2439b9a2\",\"error_call_back_message\":null,\"voucher_type\":1},{\"org_refid\":\"AB80B9D2-9747-4583-AA60-8286244ECA49\",\"success\":true,\"error_code\":null,\"error_message\":\"\",\"session_id\":\"e6f76623-3c50-46a0-878e-4599940bf028\",\"error_call_back_message\":null,\"voucher_type\":1}]"
 }
Trong đó:
- app_id: Mã ứng dụng được MISA cung cấp cho đối tác để sử dụng API kết nối của MISA (là ClientID được Developer tạo khi đăng ký sản phẩm tích hợp). Mã này dùng để nhận diện ứng dụng của đối tác khi thực hiện các lời gọi đến api kết nối.
- error_code: Mã lỗi - Xem mô tả Danh sách mã lỗi
- error_message: Thông tin lỗi chi tiết.
- signature = ký thông tin data bằng SHA256HMAC(key là ClientID mà AMIS kế toán cung cấp cho ứng dụng) để API nhận biết được đây là kết quả do AMIS kế toán trả về.
- org_company_code: Domain khách hàng của phía đối tác (dùng để phân biệt các khách hàng/dữ liệu của đối tác).
- data_type: Loại kết quả trả về. Xem mô tả Danh sách các loại kết quả trả về
- data: Danh sách dữ liệu trả về. Xem mô tả Chi tiết kết quả trả về
2. Output: 
-Trường hợp gọi đúng:
 {
 "Success": true,
 "ErrorMessage": ""
 }
-Trường hợp gọi sai:
 {
 "Success": false,
 "ErrorCode": "InvalidParam",
 "ErrorMessage": "Signature invalid"
 }
Trong đó:
- Success: true - thành công, false - thất bại (xem thông tin chi tiết tại ErrorCode và ErrorMessage).
- ErrorCode: Mã lỗi. Xem mô tả Danh sách mã lỗi
- ErrorMessage: Thông tin lỗi chi tiết.3. Lưu ý: 
- Chỉ có một hàm callback cho tất cả các lời gọi, sử dụng thông tin data_type của đầu vào để phân biệt callback của hàm nào, mỗi data_type sẽ có cấu trúc được định nghĩa khác nhau, được mô tả theo bảng enum bên dưới.
- Dữ liệu sẽ được trả về thông tin data của output dưới dạng chuỗi json.4. Hàm demo api callback: 
Để giúp đối tác hình dung được rõ hơn về cách thực thi của api callback, AMIS Kế toán đã dựng demo ví dụ về một hàm demo api callback:
-Đường dẫn đã được hosting: {APIUrl}/api/oauth/actopensupport/call_back_data_demo.
-Dưới đây là Sourcode của hàm call back data demo phía trên, đối tác có thể tham khảo để dựng api callback của mình. Lưu ý:
- Sau khi được MISA cung cấp cho app_id chính thức, đối tác phải sửa lại thông tin _app_id = bằng app_id được MISA cung cấp
- Việc validate có phải là dữ liệu được trả ra từ api của MISA hay không là không bắt buộc, quý khách có thể thi công hoặc không thi công, điều này tùy thuộc vào mức độ bảo mật của phía đối tác, thi công thêm việc này chỉ nhằm mục đích giúp giảm tải, hạn chế việc phải xử lý các request rác đến từ phía các đối tượng có mục đích khác đối với hệ thống server của khách hàng.(Xem demo hàm api callback ở mô tả bên dưới)

**Mô tả hàm nhận dữ liệu callback**

using Microsoft.AspNetCore.Authorization;
 using Microsoft.AspNetCore.Mvc;
 using Newtonsoft.Json;
 using System;
 using System.Collections.Generic;
 using System.Security.Cryptography;
 using System.Text;
 using System.Threading.Tasks;
 [ApiController]
 [Route("actopensupport")]//tên router này đối tác có thể sửa lại tùy theo nhu cầu, ví dụ:openapi
 [AllowAnonymous]
 public partial class ACTOpenCallbackDemoController : ControllerBase//đây là controller dùng cho khách hàng tham khảo callback api của misa
 {
 string _app_id = "0e0a14cf-9e4b-4af9-875b-c490f34a581b";//id ứng dụng được MISA cung cấp (ở đây đang fix app_id của tài khoản ACT demo của MISA, khi nào được MISA chính thức cung cấp app_id thì phải thay lại appid cho đúng)
 public ACTOpenCallbackDemoController()//hàm tạo
 {
 }
 [HttpPost("call_back_data_demo")]//Hàm callback của các mã ứng dụng phục vụ demo của MISA, tên method này đối tác có thể sửa lại tùy theo nhu cầu, ví dụ sửa thành call_back_data
 public CallbackDataOutput CallBackData(CallbackDataInput param)
 {
 CallbackDataOutput result = new CallbackDataOutput();
 try
 {
 //validate xem có phải là dữ liệu được gọi đến từ hệ thống AMIS Kế toán hay không?
 var signature = GeneratorSHA256HMAC(param.data, _app_id);//sinh chữ ký để so sánh với chữ ký được gửi kèm dữ liệu đầu vào
 if (!(signature == param.signature))//nếu khác nhau thì đây k phải dữ liệu được trả về từ hệ thống AMIS Kế toán
 {
 result.Success = false;
 result.ErrorCode = "InvalidParam";
 result.ErrorMessage = "Signature invalid";
 }
 else
 {//phần xử lý dữ liệu callback này nên chạy trong thread khác hoặc đẩy vào một queue khác xử lý để đảm bảo hiệu năng chung cho hệ thống
 Task ts = new Task(() =>
 {
 DoCallBackData(param);
 });
 ts.Start();
 }
 }
 catch (Exception ex)
 {
 result.Success = false;
 result.ErrorCode = "Exception";
 result.ErrorMessage = ex.Message;
 }
 return result;
 }
 private void DoCallBackData(CallbackDataInput param)//Thực hiện xử lý thông tin callback
 {
 //xử lý thông tin callback
 SaveCallBack(param);//save thông tin callback ra một kho dữ liệu để tiện checking về sau:
 if (param != null)
 {
 switch ((CallBackDataType)param.data_type)
 {
 case CallBackDataType.SaveVoucher://callback hàm cất
 case CallBackDataType.DeleteVoucher://callback hàm xóa
 List<CallbackDataDetail> data = JsonConvert.DeserializeObject<List<CallbackDataDetail>>(param.data);
 if(data!=null)
 {
 foreach(CallbackDataDetail item in data)
 {
 //xử lý cập nhật trạng thái của từng org_refid vào đây
 //....
 }
 }
 break;
 //phía dưới đây case thêm các CallBackDataType cần quan tâm
 default:
 break;
 }
 DeleteCallBack(param);//xử lý callback thành công rồi thì xóa trong kho dữ liệu tạm đi
 }
 }
 private void DeleteCallBack(CallbackDataInput param)//xóa callback lưu tạm trong kho dữ liệu
 {
 //.....
 }
 private void SaveCallBack(CallbackDataInput param)// lưu nguyên bản thông tin callback tạm trong kho dữ liệu để đề phòng việc xử lý phía sau gặp lỗi ==> có thể vào lại kho này để checking lại
 {
 //.....
 }
 private string GeneratorSHA256HMAC(string input, string key)//Hàm mã hóa SHA256 có key
 {
 if (input == null)
 {
 input = string.Empty;
 }
 byte[] apiKey = Encoding.UTF8.GetBytes(key);
 string hashString = "";
 using (HMACSHA256 hmac = new HMACSHA256(apiKey))
 {
 byte[] hash = hmac.ComputeHash(Encoding.UTF8.GetBytes(input));
 if (hash != null && hash.Length > 0)
 {
 int i = 0;
 while (i < hash.Length)
 {
 // hex format
 hashString += hash[i].ToString("X2").ToLower();
 i += 1;
 }
 }
 }
 return hashString;
 }
 public enum CallBackDataType : int
 {
 None = 0,//chưa xác định
 SaveVoucher = 1,//callback của hàm cất (save)
 DeleteVoucher = 2,//callback của hàm xóa (delete)
 UpdateDocumentRef = 4,//(chỉ dùng cho ứng dụng ASP của MISA, đối tác không cần quan tâm thông tin này) Cờ để MAKT gọi khi thực hiện sửa, xóa chứng từ → cập nhật dữ liệu về asp
 UpdateTaxInfoASP = 5//(chỉ dùng cho ứng dụng ASP của MISA, đối tác không cần quan tâm thông tin này) cờ để AMIS KT gọi vào cập nhật thông tin cục thuế của KH đã kết nối với AMIS KT
 }
 public class CallbackDataInput//class chứa tham số
 {
 public bool success { get; set; }//Trạng thái: true thành công, false thất bại
 public string error_code { get; set; }//Mã lỗi
 public string error_message { get; set; } = string.Empty;//Thông tin chi tiết lỗi
 public string signature { get; set; }//chữ ký: = thông tin dùng hàm GeneratorSHA256HMAC(data , key là app_id do MISA cung cấp cho ứng dụng)
 public int data_type { get; set; }//Loại dữ liệu trả về
 public string data { get; set; }//dữ liệu chứa json kết quả trả về
 public string org_company_code { get; set; }//Mã công ty phía dữ liệu nguồn
 public string app_id { get; set; }//ID ứng dụng
 }
 public class CallbackDataOutput//class chứa kết quả
 {
 public bool Success { get; set; } = true;
 public string ErrorCode { get; set; }
 public string ErrorMessage { get; set; } = string.Empty;
 public string Data { get; set; }
 }
 public partial class CallbackDataDetail
 {
 public string org_refid { get; set; }// ID gốc của chứng từ
 public bool success { get; set; }//Trạng thái: true thành công, false thất bại
 public string error_code { get; set; }//Mã lỗi
 public string error_message { get; set; } = string.Empty;//Thông tin chi tiết lỗi
 public Guid? session_id { get; set; }//Lỗi của phiên làm việc nào
 public string error_call_back_message { get; set; }//Lỗi gọi hàm callback đến api callback của đối tác của lần gọi trước đó
 public int? voucher_type { get; set; }//Loại chứng từ
 }
 }

**Mô tả thông tin Danh sách mã lỗi (ErrorCode/error_code)**

| Mã lỗi | Mô tả |
| Exception | Lỗi chưa xác định được nguyên nhân |
| InvalidAPPID | Lỗi sai APPID (có thể do đang không sử dụng đúng appid do AMIS Kế toán cung cấp cho dự án) |
| InvalidToken | Lỗi do token không hợp lệ |
| ExpiredToken | Lỗi do token đã hết hạn (khi xảy ra lỗi này thì cần phải gọi lại hàm connect để lấy lại token mới nhất) |
| InvalidParam | Tham số không hợp lệ |
| IsCreatedVoucher | Đã sinh chứng từ kế toán |
| VoucherNotFound | Không tìm thấy đề nghị sinh chứng từ kế toán |
| DBAmisNotConnectDBAC | Chưa thiết lập kết nối với dữ liệu kế toán nào |
| InvalidAccessToken | Lỗi do mã truy cập không hợp lệ |
| AppIDDisconnect | Đã ngắt kết nối ứng dụng |

**Mô tả enum data_type**

| Mã kết quả | Mô tả |
| 1 | Hàm cắt |
| 2 | Hàm xóa |
| 3 | Hàm sửa |
| 6 | Đồng bộ phiếu xuất kho |
| 7 | Hàm sinh danh mục |

**Mô tả thông tin Chi tiết kết quả trả về (call_back_data_detail)**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| app_id | string | ID của ứng dụng |
| data_type | int? | Kiểu dữ liệu trả về - Xem mô tả Danh sách kết quả trả về |
| error_callback_message | string | Nguyên nhân lỗi không đẩy được dữ liệu |
| error_code | string | Mã lỗi - Xem mô tả Danh sách mã lỗi |
| error_message | string | Thông báo lỗi |
| org_company_code | string | Domain của dữ liệu nguồn |
| org_order_refid | string | ID của chứng từ dữ liệu gốc |
| success | bool? | Thành công hay thất bại |
| voucher_type | int? | Loại chứng từ - Xem mô tả Danh sách loại chứng từ |

**Enum Danh sách loại chứng từ (voucher_type)**

| Mã loại chứng từ | Loại chứng từ |
| 0 | Chưa xác định |
| 1 | Thu tiền gửi |
| 2 | Chuyển tiền nội bộ |
| 3 | Chi tiền gửi |
| 4 | Phiếu chi |
| 5 | Phiếu thu |
| 6 | Chứng từ nghiệp vụ khác |
| 7 | Nhập kho |
| 8 | Xuất kho |
| 9 | Chuyển kho |
| 10 | Bán giảm giá |
| 11 | Hóa đơn bán hàng |
| 12 | Bán trả lại |
| 13 | Bán hàng |
| 14 | Mua giảm giá |
| 15 | Hóa đơn mua hàng |
| 16 | Mua trả lại |
| 17 | Mua dịch vụ |
| 18 | Mua hàng |
| 19 | Kiểm kê kho |
| 20 | Đơn đặt hàng |
| 21 | Đơn mua hàng |
| 26 | Lệnh sản xuất |
| 29 | Hợp đồng bán |

## Lấy danh sách kết quả xử lý (callback)

### Lấy danh sách kết quả xử lý (callback) — Lấy danh sách kết quả xử lý (callback)

`POST /amiskt/v1/get_call_back_detail_error`  (item=postamisktv1getcallbackdetailerror)

Sử dụng khi không nhận được kết quả xử lý của các hàm bất đồng bộ qua api callback mà khách hàng xây dựng (vì một số lý do nào đó mà không thể gọi được api callback của khách hàng).
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `from_date` (datetime) **bắt buộc** — 2023-01-01 _vd: Từ ngày_
- `to_date` (datetime) **bắt buộc** — 2023-12-01 _vd: Đến ngày_
- `skip` (int) **bắt buộc** — số bản ghi bỏ qua ở trang lấy về _vd: 0_
- `take` (int) **bắt buộc** — số bản ghi lấy về _vd: 100_

**Response**

- `Success` (bool)  — true - thành công, false - thất bại (xem thông tin chi tiết tại ErrorCode và ErrorMessage).
- `ErrorMessage` (string)  — Thông tin lỗi chi tiết.
- `Data` (string)  — Dữ liệu trả về
- `CustomData` (string)  — Thông tin dữ liệu đi kèm (Vd : tổng số bản ghi)

**Header**

- `ClientID ` (string) **bắt buộc** — ClientID được MISA cấp khi đăng ký tích hợp
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token

**Body ví dụ**
```json
{
  "from_date": "2023-01-01",
  "to_date": "2023-12-31",
  "skip": "0",
  "take": "100"
}
```

## Chứng từ

### Chứng từ › Chi tiền mặt — Đẩy yêu cầu sinh chứng từ Chi tiền mặt

`POST /amiskt/v1/save`  (item=postamisktv1save12)

API đẩy yêu cầu sinh chứng từ Chi tiền mặt (voucher_type = 4) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Chi tiền mặt.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Chi tiền mặt). Chi tiết Xem cấu trúc voucher - Chi tiền mặt. _vd: Xem cấu trúc voucher - Chi tiền mặt_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Chi tiền mặt (ca_payment)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 4 |
| org_refid | Guid | x | Chứng từ trên dữ liệu gốc (trường bắt buộc) |
| org_refno | String | x | Số chứng từ trên dữ liệu gốc. |
| org_reftype | Int | | Ký hiệu loại chứng từ trên dữ liệu gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã đối tượng |
| account_object_name | String | | Tên người nộp tiền/ kho bạc |
| account_object_address | String | | Điạ chỉ người nộp tiền |
| account_object_contact_name | String | | Tên người lĩnh tiền |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_code | String | | Mã nhân viên |
| employee_name | String | | Tên nhân viên |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| reason_type_id | Int | x | Lý do chi: 24 - Trả tiền nhà cung cấp 21 - Tạm ứng cho nhân viên 25 - Chi mua ngoài có hóa đơn 22 - Gửi tiền vào ngân hàng 23 - Chi khác |
| refno_finance | String | | Số chứng từ (trường hợp đơn vị muốn tự quản lý số chứng từ) |
| reforder | long | | Số thứ tự chứng từ nhập vào database |
| refdate | DateTime | x | Ngày chứng từ |
| reftype | Int | x | Loại chứng từ của AMIS kế toán 1020: Chi tiền mặt |
| posted_date | DateTime | x | Ngày hạch toán |
| exchange_rate | Decimal | x | Tỷ giá (Default = 1) |
| total_amount_oc | Decimal | x | Tổng tiền nguyên tệ (Default = 0) |
| total_amount | Decimal | x | Tổng tiền quy đổi (Default = 0) |
| journal_memo | String | | Diễn giải lý do thu |
| currency_id | String | | Loại tiền |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Danh sách hàng hóa - Xem mô tả ca_payment_detail |

**Thông tin thêm - ca_payment**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| cash_book_posted_date | DateTime? | | Ngày ghi sổ thủ quỹ |
| created_by | string | | |
| created_date | DateTime? | | |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| document_included | string | | Kèm theo chứng từ gốc |
| gl_voucher_refid | Guid? | | |
| inv_id | string | | ID hóa đơn đầu vào |
| is_environment_vat | bool? | | |
| is_import_vat | bool? | | |
| is_posted_cash_book_finance | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ tài chính) |
| is_posted_cash_book_management | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ quản trị) |
| is_posted_finance | bool? | | Trạng thái ghi sổ Sổ tài chính |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| is_special_vat | bool? | | |
| is_vat | bool? | | |
| modified_by | string | | |
| modified_date | DateTime? | | |
| refno_management | string | | Số chứng từ sổ quản trị |
| settlement_deadline_date | DateTime? | | |

**Mô tả thông tin ca_payment_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên TK ngân hàng |
| account_object_id | Guid | | ID đối tượng (bắt buộc đối với trường hợp tài khoản quản lý theo đối tượng) (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã đối tượng |
| account_object_name | String | | Tên đối tượng |
| sort_order | Int | x | Thứ tự sắp xếp |
| bank_account_id | Guid | | ID TK ngân hàng (bắt buộc đối với trường hợp tài khoản quản lý theo tài khoản ngân hàng) |
| bank_account_number | String | | Số TK |
| bank_name | String | | Tên chi nhánh TK ngân hàng |
| amount_oc | Decimal | x | Số tiền nguyên tệ (Default = 0) |
| amount | Decimal | x | Số tiền quy đổi (Default = 0) |
| vat_amount | Decimal | | Tổng tiền thuế quy đổi (Default = 0) |
| vat_amount_oc | Decimal | | Tổng tiền thuế nguyên tệ (Default = 0) |
| vat_rate | Decimal | | Thuế suất |
| vat_description | String | | Diễn giải thuế |
| vat_account | String | | Tài khoản thuế |
| description | String | | Diễn giải |
| debit_account | String | x | Tài khoản nợ |
| credit_account | String | x | Tài khoản có |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| purchase_purpose_code | String | | Mã HHDV mua vào |
| purchase_purpose_id | Object | x | Mã nhóm hàng hóa dịch vụ Cần truyền purchase_purpose_id tương ứng của mỗi loại để tự động mapping trên hệ thống Amis Kế toán { "purchase_purpose_code": "1", "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8", "purchase_purpose_name": "Hàng hoá, dịch vụ dùng riêng cho SXKD chịu thuế GTGT và sử dụng cho các hoạt động cung cấp hàng hoá, dịch vụ không kê khai, nộp thuế GTGT đủ điều kiện khấu thuế" }, { "purchase_purpose_code": "2", "purchase_purpose_id": "d1609311-93aa-41c3-9d24-020bb6d47af5", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng chung cho SXKD chịu thuế và không chịu thuế đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "3", "purchase_purpose_id": "dcf4c47b-dd5b-4e2b-a524-4dbf6f815339", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng cho dự án đầu tư đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "4", "purchase_purpose_id": "1145d797-1304-446a-8fe9-d8b94f4568e2", "purchase_purpose_name": "Hàng hóa, dịch vụ không đủ điều kiện khấu trừ" }, { "purchase_purpose_code": "5", "purchase_purpose_id": "c1c27910-be49-470e-a9de-f32321b9d12e", "purchase_purpose_name": "Hàng hóa, dịch vụ không phải tổng hợp trên tờ khai 01\/ GTGT" } |

**Thông tin thêm - ca_payment_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| business_type | int? | | |
| cash_out_amount_finance | decimal | | Quy đổi theo Tỷ giá xuất quỹ sổ tài chính |
| cash_out_amount_management | decimal | | Quy đổi theo Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_account_number_finance | string | | Tài khoản xử lý chênh lệch Tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_account_number_management | string | | Tài khoản xử lý chênh lệch Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_amount_finance | decimal | | Chênh lệch Tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_amount_management | decimal | | Chênh lệch Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_vat_amount_finance | decimal | | Chênh lệch tiền thuế |
| cash_out_diff_vat_amount_management | decimal | | Chênh lệch tiền thuế sổ quản trị |
| cash_out_exchange_rate_finance | decimal | | Tỷ giá xuất quỹ sổ tài chính |
| cash_out_exchange_rate_management | decimal | | Tỷ giá xuất quỹ sổ quản trị |
| cash_out_vat_amount_finance | decimal | | Tiền thuế quy đổi theo Tỷ giá xuất quỹ sổ tài chính |
| cash_out_vat_amount_management | decimal | | Tiền thuế quy đổi theo Tỷ giá xuất quỹ sổ quản trị |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trich yeu hop dong - Thông tin chưa hỗ trợ kết nối |
| debt_agreement_id | Guid? | | Khế ước vay |
| expense_item_code | string | | Mã KMCP - Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Thông tin chưa hỗ trợ kết nối |
| inv_date | DateTime? | | Ngày hóa đơn |
| inv_no | string | | Số hóa đơn |
| inv_series | string | | Ký hiệu hóa đơn |
| inv_template_no | string | | Mẫu số hóa đơn |
| is_have_invoice | bool? | | Có hóa đơn |
| job_code | string | | Mã ÐT TPCP |
| job_id | Guid? | | ĐT tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên ĐT tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| list_item_code | string | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Thông tin chưa hỗ trợ kết nối |
| loan_agreement_refid | Guid? | | ID khế ước vay |
| loan_agreement_refno | string | | Số chứng từ khế ước vay |
| order_code | string | | Mã đơn hàng (bán hàng) |
| order_id | Guid? | | Id Đơn hàng |
| organization_unit_code | string | | Mã phòng ban - Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Thông tin chưa hỗ trợ kết nối |
| project_work_code | string | | Mã công trình - Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/vụ việc - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | Hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trich yeu hop dong mua - Thông tin chưa hỗ trợ kết nối |
| pu_order_refid | Guid? | | |
| purchase_purpose_code | string | | |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK |
| tax_account_object_address | string | | Địa chỉ đối tượng tab thuế |
| tax_account_object_code | string | | |
| tax_account_object_id | Guid? | | Đối tượng thuế |
| tax_account_object_name | string | | Tên đối tượng tab thuế |
| tax_account_object_tax_code | string | | Mã số thuế đối tượng tab thuế |
| un_resonable_cost | bool? | | Chi phí không hợp lý |
| vat_amount | decimal | | Tiền thuế quy đổi |
| vat_amount_oc | decimal | | Tiền thuế |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "voucher_type": 4,
          "org_refid": "4FD6C806-B3DD-4308-BEAF-54AA1C8F1DD3",
          "org_refno": "PC000022",
          "org_reftype": 1020,
          "org_reftype_name": "phiếu chi 3",
          "refdate": "2024-07-26",
          "reftype": 1020,
          "refno_finance": "PC00022",
          "reason_type_id": 23,
          "document_included": 2,
          "posted_date": "2024-07-26",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
          "account_object_code": "nxson_makh02",
          "account_object_name": "nxson - tên khách hàng",
          "account_object_address": "nxson - địa chỉ khách hàng",
          "account_object_contact_name": "người nộp",
          "journal_memo": "chi tiền cho nxson",
          "employee_id": "9ca66053-c3b9-4edd-90ef-4ed356940a70",
          "employee_name": "Nguyễn Phương Thảo",
          "employee_code": "NV000001",
          "currency_id": "VND",
          "exchange_rate": 1,
          "total_amount_oc": 150000,
          "total_amount": 150000,
          "state": 0,
          "created_date": "2024-07-26T08:12:18.4114112+07:00",
          "created_by": "Admin",
          "modified_date": "2024-07-26T08:12:18.4114112+07:00",
          "modified_by": "Admin",
          "detail": [
            {
              "sort_order": 1,
              "amount_oc": 150001,
              "amount": 150001,
              "description": "Thu tiền của nxson",
              "debit_account": "1111",
              "credit_account": "131",
              "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
              "account_object_name": "nxson - tên khách hàng",
              "account_object_address": "nxson - địa chỉ khách hàng",
              "account_object_code": "nxson_makh02",
              "business_type": 0,
              "account_object_tax_code": "0101243150-198"
            }
          ]
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Thu tiền mặt — Đẩy yêu
 cầu sinh chứng từ Thu tiền mặt

`POST /amiskt/v1/save`  (item=postamisktv1save17)

API đẩy yêu cầu sinh chứng từ Thu tiền mặt (voucher_type = 5) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Thu tiền mặt.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Thu tiền mặt). Chi tiết Xem cấu trúc voucher — Thu tiền mặt _vd: Xem cấu trúc voucher — Thu tiền mặt_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Thu tiền mặt (ca_receipt)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 5 |
| org_refid | Guid | x | Chứng từ trên dữ liệu gốc (trường bắt buộc) |
| org_refno | String | x | Số chứng từ trên dữ liệu gốc |
| org_reftype | Int | | Ký hiệu loại chứng từ trên dữ liệu gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã đối tượng |
| account_object_name | String | | Tên người nộp tiền/ kho bạc |
| account_object_address | String | | Điạ chỉ người nộp tiền |
| account_object_contact_name | String | | Tên người nộp tiền |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_code | String | | Mã nhân viên |
| employee_name | String | | Tên nhân viên |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| reason_type_id | Int | | Lý do thu: Thu tiền khách hàng: 14 Rút tiền gửi nhập quỹ: 10 Thu hoàn ứng nhân viên: 12 Khác: 13 |
| refno_finance | String | | Số chứng từ (trường hợp đơn vị muốn tự quản lý số chứng từ) |
| reforder | long | | Số thứ tự chứng từ nhập vào database |
| refdate | DateTime | x | Ngày chứng từ |
| reftype | Int | x | Loại chứng từ của AMIS kế toán 1010: Thu tiền mặt |
| reftype_name | String | | Tên loại chứng từ |
| posted_date | DateTime | x | Tên loại chứng từ |
| exchange_rate | Decimal | | Tỷ giá (Default = 0) |
| total_amount_oc | Decimal | | Tổng tiền nguyên tệ (Default = 0) |
| total_amount | Decimal | | Tổng tiền quy đổi (Default = 0) |
| journal_memo | String | | Diễn giải lý do thu |
| currency_id | String | | Loại tiền |
| document_included | Int | | Số chứng từ kèm theo |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả ca_receipt_detail |

**Thông tin khác - ca_receipt**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json. |
| cash_book_posted_date | DateTime? | | Ngày ghi sổ quỹ |
| created_by | string | | Người lập chứng từ |
| created_date | DateTime? | | Ngày lập chứng từ |
| gl_voucher_refid | Guid? | | |
| is_posted_cash_book_finance | bool? | | Trạng thái ghi sổ quỹ (Sổ tài chính) |
| is_posted_cash_book_management | bool? | | Trạng thái ghi sổ quỹ (Sổ quản trị) |
| is_posted_finance | bool? | | Trạng thái ghi sổ Sổ tài chính |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| modified_by | string | | Người sửa chứng từ lần cuối |
| modified_date | DateTime? | | Ngày sửa chứng từ lần cuối |
| refid | Guid? | | PK |
| refno_management | string | | Số chứng từ sổ quản trị |

**Mô tả thông tin ca_receipt_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên TK ngân hàng |
| account_object_id | Guid | | ID đối tượng (trường hợp tài khoản bắt buộc phải quản lý theo đối tượng thì không được bỏ trống trường này) (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | Guid | | Mã đối tượng |
| sort_order | Int | x | Thứ tự sắp xếp |
| business_type | Int | | Nghiệp vụ: 0 - Chiết khấu thương mại (bán hàng) 1 - Giảm giá hàng bán 2 - Trả lại hàng bán |
| bank_account_id | Guid | | ID TK ngân hàng (trường hợp tài khoản bắt buộc phải quản lý theo ngân hàng thì không được bỏ trống trường này) |
| bank_account_number | String | | Số tài khoản ngân hàng |
| bank_name | String | | Tên chi nhánh ngân hàng |
| amount_oc | Decimal | x | Số tiền nguyên tệ (Default = 0) |
| amount | Decimal | x | Số tiền quy đổi (Default = 0) |
| description | String | | Diễn giải |
| debit_account | String | x | Tài khoản nợ |
| credit_account | String | x | Tài khoản có |

**Thông tin khác - ca_receipt_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| cash_out_amount_finance | decimal | | Quy đổi theo tỷ giá xuất quỹ sổ tài chính |
| cash_out_amount_management | decimal | | Quy đổi theo tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_account_number_finance | string | | Tài khoản xử lý chênh lệch tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_account_number_management | string | | Tài khoản xử lý chênh lệch tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_amount_finance | decimal | | Chênh lệch tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_amount_management | decimal | | Chênh lệch tỷ giá xuất quỹ sổ quản trị |
| cash_out_exchange_rate_finance | decimal | | Tỷ giá xuất quỹ sổ tài chính |
| cash_out_exchange_rate_management | decimal | | Tỷ giá xuất quỹ sổ quản trị |
| contract_code | string | | Mã/Số hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| debt_agreement_id | Guid? | | Khế ước vay |
| expense_item_code | string | | Mã khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí (dùng cho Thu tiền khách hàng) - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| job_code | string | | Mã đối tượng tập hợp chi phí |
| job_id | Guid? | | Tên đối tượng tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| loan_agreement_refid | Guid? | | ID khế ước vay |
| loan_agreement_refno | string | | Số chứng từ khế ước vay |
| order_code | string | | Mã đơn hàng (bán hàng) |
| order_id | Guid? | | Đơn đặt hàng |
| organization_unit_code | string | | Mã phòng ban - Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| project_work_code | string | | Mã công trình - Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/vụ việc - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | Hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trích yếu hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_order_refid | Guid? | | |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK |
| un_resonable_cost | bool? | | |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "voucher_type": 5,
          "org_refid": "5FD6C806-B3DD-4308-BEAF-54AA1C8F1DD1",
          "org_refno": "PT000022",
          "org_reftype": 1010,
          "org_reftype_name": "phiếu thu",
          "refdate": "2024-07-26",
          "reftype": 1010,
          "refno_finance": "PT00022",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
          "account_object_code": "nxson_makh02",
          "account_object_name": "nxson - tên khách hàng",
          "account_object_address": "nxson - địa chỉ khách hàng",
          "account_object_contact_name": "người nộp",
          "journal_memo": "thu tiền của nxson",
          "employee_id": "9ca66053-c3b9-4edd-90ef-4ed356940a70",
          "employee_name": "Nguyễn Phương Thảo",
          "employee_code": "NV000001",
          "currency_id": "VND",
          "exchange_rate": 1,
          "total_amount_oc": 150000,
          "total_amount": 150000,
          "posted_date": "2024-07-26",
          "reason_type_id": 13,
          "document_included": 0,
          "state": 0,
          "created_date": "2024-07-26T08:12:18.4114112+07:00",
          "created_by": "Admin",
          "modified_date": "2024-07-26T08:12:18.4114112+07:00",
          "modified_by": "Admin",
          "detail": [
            {
              "sort_order": 1,
              "amount_oc": 150001,
              "amount": 150001,
              "description": "Thu tiền của nxson",
              "debit_account": "1111",
              "credit_account": "131",
              "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
              "account_object_name": "nxson - tên khách hàng",
              "account_object_address": "nxson - địa chỉ khách hàng",
              "account_object_code": "nxson_makh02",
              "business_type": 0,
              "account_object_tax_code": "0101243150-198"
            }
          ]
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Chi tiền gửi — Đẩy yêu cầu sinh chứng từ Chi tiền gửi

`POST /amiskt/v1/save`  (item=postamisktv1save19)

API đẩy yêu cầu sinh chứng từ Chi tiền gửi (voucher_type = 3) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Chi tiền gửi.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Chi tiền gửi). Chi tiết Xem cấu trúc voucher - Chi tiền gửi. _vd: Xem cấu trúc voucher - Chi tiền gửi_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Chi tiền gửi (ba_withdraw)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 3 |
| org_refid | Guid | x | Chứng từ trên dữ liệu gốc |
| org_refno | String | x | Số chứng từ trên dữ liệu gốc |
| org_reftype | Int | | Ký hiệu loại chứng từ trên dữ liệu gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| account_object_address | String | | địa chỉ người nộp tiền |
| account_object_code | String | | mã đối tượng |
| account_object_id | Guid | | ID người nộp tiền (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | tên người nộp tiền |
| account_object_bank_account | String | | số TK ngân hàng |
| account_object_bank_account_name | String | | tên TK ngân hàng |
| bank_account_id | Guid | | ID tài khoản ngân hàng nhận tiền |
| bank_account_number | String | | số TK ngân hàng nhận tiền |
| bank_name | String | | tên TK ngân hàng |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| employee_code | String | | Mã nhân viên |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | tên nhân viên |
| journal_memo | String | | diễn giải lý do thu |
| posted_date | DateTime | x | ngày hạch toán |
| reason_type_id | Int | x | Lý do chi Trả các khoản vay: 40 Trả lương nhân viên: 41 Tạm ứng cho nhân viên: 42 Trả tiền nhà cung cấp: 44 (k có hóa đơn) Chi khác: 43 Chi mua ngoài có hóa đơn: 45 |
| reason_type_name | String | | Tên lý do thu |
| refno_finance | String | | Số chứng từ |
| reforder | long | | Số thứ tự chứng từ nhập vào database |
| refdate | DateTime | x | Ngày chứng từ |
| reftype | Int | x | Loại chứng từ của AMIS kế toán 1510: Ủy nhiệm chi 1520: Séc tiền mặt 1530: Séc chuyển khoản |
| posted_date | DateTime | x | Ngày hạch toán |
| exchange_rate | Decimal | x | Tỷ giá (Default = 1) |
| total_amount_oc | Decimal | x | Tổng tiền nguyên tệ (Default = 0) |
| total_amount | Decimal | x | Tổng tiền quy đổi (Default = 0) |
| total_vat_amount | Decimal | | Thuế quy đổ |
| total_vat_amount_oc | Decimal | | Thuế nguyên tệ |
| journal_memo | String | | Diễn giải lý do thu |
| currency_id | String | | Loại tiền |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả ba_withdraw_detail |

**Thông tin khác - ba_withdraw**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_object_bank_name | string | | Tên ngân hàng đơn vị nhận tiền |
| account_object_contact_idnumber | string | | Số CMTND của người lĩnh tiền. |
| account_object_contact_issue_by | string | | Nơi cấp CMTND người lĩnh tiền |
| account_object_contact_issue_date | DateTime? | | Ngày cấp CMTND người lĩnh tiền |
| account_object_contact_name | string | | Người lĩnh tiền |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| bank_code | string | | Mã ngân hàng tài khoản chi |
| created_by | string | | |
| created_date | DateTime? | | |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| is_create_from_accontant_fee | bool? | | UNC có phải sinh ra từ hạch toán phí lệnh chuyển tiền hay không |
| is_create_from_eb_history | bool? | | |
| is_environment_vat | bool? | | |
| is_import_vat | bool? | | |
| is_posted_finance | bool? | | Trạng thái (Ghi sổ/Chưa ghi sổ) |
| is_posted_management | bool? | | Trạng thái ghi vào sổ quản trị |
| is_special_vat | bool? | | |
| is_vat | bool? | | |
| modified_by | string | | |
| modified_date | DateTime? | | |
| settlement_deadline_date | DateTime? | | |

**Mô tả thông tin ba_withdraw_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên TK ngân hàng |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã đối tượng |
| sort_order | Int | x | Thứ tự sắp xếp |
| amount_oc | Decimal | x | Số tiền nguyên tệ (Default = 0) |
| amount | Decimal | x | Số tiền quy đổi (Default = 0) |
| vat_amount | Decimal | | Tổng tiền thuế quy đổi (Default = 0) |
| vat_amount_oc | Decimal | | Tổng tiền thuế nguyên tệ (Default = 0) |
| vat_rate | Decimal | | Thuế suất |
| vat_description | String | | Diễn giải thuế |
| description | String | | Diễn giải |
| debit_account | String | x | Tài khoản nợ |
| credit_account | String | x | Tài khoản có |
| purchase_purpose_code | String | | Mã HHDV mua vào |
| purchase_purpose_id | Object | x | Mã nhóm hàng hóa dịch vụ Cần truyền purchase_purpose_id tương ứng của mỗi loại để tự động mapping trên hệ thống Amis Kế toán { "purchase_purpose_code": "1", "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8", "purchase_purpose_name": "Hàng hoá, dịch vụ dùng riêng cho SXKD chịu thuế GTGT và sử dụng cho các hoạt động cung cấp hàng hoá, dịch vụ không kê khai, nộp thuế GTGT đủ điều kiện khấu thuế" }, { "purchase_purpose_code": "2", "purchase_purpose_id": "d1609311-93aa-41c3-9d24-020bb6d47af5", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng chung cho SXKD chịu thuế và không chịu thuế đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "3", "purchase_purpose_id": "dcf4c47b-dd5b-4e2b-a524-4dbf6f815339", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng cho dự án đầu tư đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "4", "purchase_purpose_id": "1145d797-1304-446a-8fe9-d8b94f4568e2", "purchase_purpose_name": "Hàng hóa, dịch vụ không đủ điều kiện khấu trừ" }, { "purchase_purpose_code": "5", "purchase_purpose_id": "c1c27910-be49-470e-a9de-f32321b9d12e", "purchase_purpose_name": "Hàng hóa, dịch vụ không phải tổng hợp trên tờ khai 01\/ GTGT" } |

**Thông tin khác - ba_withdraw_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| business_type | int? | | Nghiệp vụ |
| cash_out_amount_finance | decimal | | Quy đổi theo Tỷ giá xuất quỹ sổ tài chính |
| cash_out_amount_management | decimal | | Quy đổi theo Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_account_number_finance | string | | Tài khoản xử lý chênh lệch Tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_account_number_management | string | | Tài khoản xử lý chênh lệch Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_amount_finance | decimal | | Chênh lệch Tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_amount_management | decimal | | Chênh lệch Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_vat_amount_finance | decimal | | Chênh lệch tiền thuế |
| cash_out_diff_vat_amount_management | decimal | | Chênh lệch tiền thuế sổ quản trị |
| cash_out_exchange_rate_finance | decimal | | Tỷ giá xuất quỹ sổ tài chính |
| cash_out_exchange_rate_management | decimal | | Tỷ giá xuất quỹ sổ quản trị |
| cash_out_vat_amount_finance | decimal | | Tiền thuế quy đổi theo Tỷ giá xuất quỹ sổ tài chính |
| cash_out_vat_amount_management | decimal | | Tiền thuế quy đổi theo Tỷ giá xuất quỹ sổ quản trị |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trich yeu hop dong - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| debt_agreement_id | Guid? | | Khế ước vay |
| expense_item_code | string | | Mã KMCP - Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| inv_date | DateTime? | | Số hóa đơn |
| inv_no | string | | Số hóa đơn |
| inv_series | string | | Ký hiệu hóa đơn |
| inv_template_no | string | | Mẫu số hóa đơn |
| is_have_invoice | bool? | | Có hóa đơn |
| job_code | string | | Mã ÐT TPCP |
| job_id | Guid? | | ĐT tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| loan_agreement_refid | Guid? | | ID khế ước vay |
| loan_agreement_refno | string | | Số chứng từ khế ước vay |
| order_code | string | | Mã đơn hàng (bán hàng) |
| order_id | Guid? | | Id Đơn hàng |
| organization_unit_code | string | | Mã phòng ban - Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| project_work_code | string | | Mã công trình - Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/vụ việc - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | Hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trich yeu hop dong mua - Thông tin chưa hỗ trợ kết nối |
| pu_order_refid | Guid? | | |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK |
| tax_account_object_address | string | | Địa chỉ đối tượng tab thuế |
| tax_account_object_code | string | | |
| tax_account_object_id | Guid? | | Đối tượng thuế |
| tax_account_object_name | string | | Tên đối tượng tab thuế |
| tax_account_object_tax_code | string | | Mã số thuế đối tượng tab thuế |
| un_resonable_cost | bool? | | |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "voucher_type": 3,
          "org_refid": "3FD6C806-B3DD-4308-BEAF-54AA1C8F1DD2",
          "org_refno": "PC00001",
          "org_reftype": 1500,
          "org_reftype_name": "chi tiền gửi 1",
          "refdate": "2024-07-26",
          "reftype": 1520,
          "refno_finance": "THG002",
          "reason_type_id": 43,
          "document_included": 2,
          "posted_date": "2024-07-26",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
          "account_object_code": "nxson_makh02",
          "account_object_name": "nxson - tên khách hàng",
          "account_object_address": "nxson - địa chỉ khách hàng",
          "account_object_contact_name": "người nộp",
          "journal_memo": "chi tiền cho nxson",
          "employee_id": "9ca66053-c3b9-4edd-90ef-4ed356940a70",
          "employee_name": "Nguyễn Phương Thảo",
          "employee_code": "NV000001",
          "account_object_bank_account": "5348597",
          "account_object_bank_name": "acb - ngân hàng nhận",
          "bank_account_id": "a840756a-4333-4eae-a1af-3bc127d56771",
          "bank_account_number": "1111111",
          "bank_name": "Ngân hàng TMCP Phương Nam - nxson chi nhánh",
          "currency_id": "VND",
          "exchange_rate": 1,
          "total_amount_oc": 150000,
          "total_amount": 150000,
          "state": 0,
          "created_date": "2024-07-26T08:12:18.4114112+07:00",
          "created_by": "Admin",
          "modified_date": "2024-07-26T08:12:18.4114112+07:00",
          "modified_by": "Admin",
          "detail": [
            {
              "sort_order": 1,
              "amount_oc": 150001,
              "amount": 150001,
              "description": "Thu tiền của nxson",
              "debit_account": "1121",
              "credit_account": "1111",
              "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
              "account_object_name": "nxson - tên khách hàng",
              "account_object_address": "nxson - địa chỉ khách hàng",
              "account_object_code": "nxson_makh02",
              "business_type": 0,
              "account_object_tax_code": "0101243150-198"
            }
          ]
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Thu tiền gửi — Đẩy yêu cầu sinh chứng từ Thu tiền gửi

`POST /amiskt/v1/save`  (item=postamisktv1save7)

API đẩy yêu cầu sinh chứng từ Thu tiền gửi (voucher_type = 1) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Thu tiền gửi.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Thu tiền gửi). Chi tiết Xem cấu trúc voucher - Thu tiền gửi.. _vd: Xem cấu trúc voucher - Thu tiền gửi_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Thu tiền gửi (ba_deposit)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 1 |
| org_refid | Guid | x | Chứng từ trên dữ liệu gốc |
| org_refno | String | x | Số chứng từ trên dữ liệu gốc |
| org_reftype | Int | | Ký hiệu loại chứng từ trên dữ liệu gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| account_object_address | String | | địa chỉ người nộp tiền. |
| account_object_id | Guid | | ID người nộp tiền (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | tên người nộp tiền |
| account_object_bank_account | String | | số TK ngân hàng |
| account_object_bank_account_name | String | | tên TK ngân hàng |
| bank_account_id | Guid | | ID tài khoản ngân hàng nhận tiền |
| bank_account_number | String | | số TK ngân hàng nhận tiền |
| bank_name | String | | tên TK ngân hàng |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| employee_code | String | | Mã nhân viên |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | tên nhân viên |
| journal_memo | String | | diễn giải lý do thu |
| posted_date | DateTime | x | ngày hạch toán |
| reason_type_id | Int | x | Lý do thu: Thu tiền khách hàng (không theo hóa đơn) 29, Thu tiền vay qua ngân hàng 30, Thu lãi đầu tư tài chính 31, Thu hoàn ứng nhân viên 32, Thu hoàn thuế GTGT 33, Thu Khác 34 |
| reason_type_name | String | | Tên lý do thu |
| refno_finance | String | | Số chứng từ (trường hợp đơn vị muốn tự quản lý số chứng từ) |
| refdate | DateTime | x | Ngày chứng từ |
| reforder | long | | Số thứ tự chứng từ nhập vào database |
| reftype | Int | x | Loại chứng từ (lấy từ bảng RefType) 1500: Thu tiền gửi |
| currency_id | String | | loại tiền |
| exchange_rate | Decimal | x | Tỷ giá hối đoái |
| total_amount | Decimal | x | tổng tiền quy đổi |
| total_amount_oc | Decimal | x | tổng tiền nguyên tệ |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả ba_deposit_detail |

**Thông tin khác - ba_deposit**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| created_by | string | | |
| created_date | DateTime? | | |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| is_create_from_eb_history | bool? | | |
| is_posted_finance | bool? | | Trạng thái (Ghi sổ/Chưa ghi sổ) |
| is_posted_management | bool? | | Trạng thái ghi vào sổ quản trị |

**Mô tả thông tin ba_deposit_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| account_object_code | String | | Mã đối tượng |
| account_object_id | Guid | | ID đối tượng (bắt buộc đối với trường hợp tài khoản quản lý theo đối tượng) (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| amount | Decimal | x | tổng tiền quy đổi (Default = 0) |
| amount_oc | Decimal | x | tổng tiền nguyên tệ (Default = 0) |
| credit_account | String | x | tài khoản có |
| debit_account | String | x | tài khoản nợ |
| description | String | x | diễn giải |
| sort_order | Int | x | thứ tự sắp xếp dòng chi tiết |

**Thông tin khác - ba_deposit_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| debt_agreement_id | Guid? | | Khế ước vay |
| expense_item_code | string | | Mã KMCP - Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí (dùng cho Thu tiền KH) - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| job_code | string | | Mã ĐT TPCP |
| job_id | Guid? | | Đối tượng THCP - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| loan_agreement_refid | Guid? | | ID khế ước vay |
| loan_agreement_refno | string | | Số chứng từ khế ước vay |
| order_code | string | | Mã đơn hàng (bán hàng) |
| order_id | Guid? | | Id Đơn hàng |
| organization_unit_code | string | | Mã phòng ban - Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| project_work_code | string | | Mã công trình - Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/Dự án - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | Hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trích yếu hợp đồng mua - Thông tin chưa hỗ trợ kết nối |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "voucher_type": 1,
          "org_refid": "1FD6C806-B3DD-4308-BEAF-54AA1C8F1DD2",
          "org_refno": "PC00002",
          "org_reftype": 1500,
          "org_reftype_name": "thu tiền gửi 2",
          "refdate": "2024-07-26",
          "reftype": 1500,
          "refno_finance": "THG002",
          "reason_type_id": 34,
          "document_included": 2,
          "posted_date": "2024-07-26",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
          "account_object_code": "nxson_makh02",
          "account_object_name": "nxson - tên khách hàng",
          "account_object_address": "nxson - địa chỉ khách hàng",
          "account_object_contact_name": "người nộp",
          "journal_memo": "chi tiền cho nxson",
          "employee_id": "9ca66053-c3b9-4edd-90ef-4ed356940a70",
          "employee_name": "Nguyễn Phương Thảo",
          "employee_code": "NV000001",
          "bank_account_id": "a840756a-4333-4eae-a1af-3bc127d56771",
          "bank_account_number": "1111111",
          "bank_name": "Ngân hàng TMCP Phương Nam - nxson chi nhánh",
          "currency_id": "VND",
          "exchange_rate": 1,
          "total_amount_oc": 150000,
          "total_amount": 150000,
          "state": 0,
          "created_date": "2024-07-26T08:12:18.4114112+07:00",
          "created_by": "Admin",
          "modified_date": "2024-07-26T08:12:18.4114112+07:00",
          "modified_by": "Admin",
          "detail": [
            {
              "sort_order": 1,
              "amount_oc": 150001,
              "amount": 150001,
              "description": "Thu tiền của nxson",
              "debit_account": "1121",
              "credit_account": "1111",
              "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
              "account_object_name": "nxson - tên khách hàng",
              "account_object_address": "nxson - địa chỉ khách hàng",
              "account_object_code": "nxson_makh02",
              "business_type": 0,
              "account_object_tax_code": "0101243150-198"
            }
          ]
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Đơn mua hàng — Đẩy yêu cầu sinh chứng từ Đơn mua hàng

`POST /amiskt/v1/save`  (item=postamisktv1save9)

API đẩy yêu cầu sinh chứng từ Đơn mua hàng (voucher_type = 21) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Đơn mua hàng.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Đơn mua hàng). Chi tiết xem cấu trúc voucher - Đơn mua hàng _vd: Xem cấu trúc voucher - Đơn mua hàng_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Đơn mua hàng**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 21 |
| org_refid | Guid | x | Chứng từ trên dữ liệu gốc |
| org_refno | String | x | Số chứng từ trên dữ liệu gốc |
| org_reftype | Int | | Ký hiệu loại chứng từ trên dữ liệu gốc. |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| account_object_id | giud | | ID NCC (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã NCC |
| account_object_name | String | | Tên NCC |
| account_object_address | String | | Địa chỉ NCC |
| account_object_tax_code | String | | Mã số thuế NCC |
| branch_id | Guid | | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| contact_name | String | | Người liên hệ |
| currency_id | String | | Loại tiền |
| created_by | String | | Người tạo |
| created_date | DateTime? | | Ngày tạo |
| discount_rate_voucher | Decimal | x | Tỷ lệ/ Tiền chiết khấu theo mặt hàng/ tổng chứng từ (Default = 0) |
| discount_type | Int | x | Loại chiết khấu: 0: Không chiết khấu 1: Theo mặt hàng 2: Theo % hóa đơn 3: Số tiền trên tổng số hóa đơn |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_code | String | | Mã nhân viên |
| employee_name | String | | Tên nhân viên |
| exchange_rate | Decimal | | Tỷ giá hối đoái |
| journal_memo | String | | Ghi chú |
| receive_address | String | | Địa chỉ nhận hàng |
| receive_date | DateTime | | Ngày nhận hàng |
| other_term | String | | Điều khoản khác |
| refdate | DateTime | x | Ngày đơn hàng |
| refno | String | | Số đơn hàng |
| reftype | Int | x | Loại chứng từ 301: Đơn mua hàng |
| status | Int | x | Tình trạng đơn hàng: 0: Chưa thực hiện 1: Đang thực hiện 2: Hoàn thành 3: Đã hủy bỏ (Default = 0) |
| total_sale_amount_oc | Decimal | x | Tổng tiền hàng nguyên tệ |
| total_sale_amount | Decimal | x | Tổng tiền hàng quy đổi |
| total_amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ |
| total_amount | Decimal | x | Tổng tiền thanh toán quy đổi |
| total_discount_amount_oc | Decimal | x | Chiết khấu nguyên tệ |
| total_discount_amount | Decimal | x | Chiết khấu quy đổi |
| total_vat_amount_oc | Decimal | x | Thuế GTGT nguyên tệ |
| total_vat_amount | Decimal | x | Thuế GTGT quy đổi |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả pu_invoice_detail |

**Thông tin khác - pu_invoice**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| display_on_book | int? | | Xác định chứng từ được hiển thị trên sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| due_date | DateTime? | | Hạn thanh toán |
| include_invoice | int? | | |
| inv_date | DateTime? | | Ngày hóa đơn |
| inv_no | string | | Số hóa đơn |
| inv_series | string | | Ký hiệu hóa đơn |
| inv_template_no | string | | Mẫu số hóa đơn |
| is_import_purchase | bool? | | |

**Mô tả thông tin pu_invoice_detail**

| Tên trường | Kiểu dữ liệu | Băt buộc | Diễn giải |
| amount | Decimal | x | Tổng tiền thanh toán quy đổi (Default = 0). |
| amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ (Default = 0) |
| description | String | x | Mô tả tên hàng |
| discount_amount | Decimal | | Tổng tiền chiết khấu quy đổi (Default = 0) |
| discount_amount_oc | Decimal | | Tổng tiền chiết khấu nguyên tệ (Default = 0) |
| discount_rate | Decimal | x | Tỷ lệ/ Tiền chiết khấu (Default = 0) |
| exchange_rate_operator | String | x | Toán tử quy đổi |
| is_description | Bool | x | Là diễn giải |
| inventory_item_code | String | x | Mã hàng |
| inventory_item_id | Guid | x | ID hàng hóa/ Vật tư (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_name | String | x | Tên hàng |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính (Default = 1) |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính (Default = 0) |
| main_unit_id | Guid | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị tính chính |
| main_unit_price | Decimal | x | Đơn giá theo đơn vị chính tính (Default = 0) |
| quantity | Decimal | x | Số lượng (Default = 0) |
| sort_order | Int | x | Thứ tự sắp xếp (Default = 1) |
| stock_code | String | | Mã kho hàng |
| stock_id | Guid | | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| stock_name | String | | Tên kho hàng |
| unit_id | Guid | | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | | Tên đơn vị tính |
| unit_price | Decimal | x | Đơn giá theo đơn vị tính (Default = 0) |
| unit_price_after_tax | Decimal | | Đơn giá theo đơn vị tính sau thuế (Default = 0) |
| vat_amount | Decimal | | Tồng tiền thuế quy đổi (Default = 0) |
| vat_amount_oc | Decimal | | Tổng tiền thuế nguyên tệ (Default = 0) |
| vat_rate | Decimal | | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |

**Thôn tin khác - pu_invoice_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| account_name | string | | Tên tài khoản |
| contract_code | string | | Thông tin chưa hỗ trợ kết nối |
| contract_id | Guid? | | PK hợp đồng bán - Thông tin chưa hỗ trợ kết nối |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| credit_account | string | | Tài khoản Có |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| debit_account | string | | Tài khoản Nợ |
| expense_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| job_code | string | | Mã đối tượng tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_id | Guid? | | Đối tượng tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| loan_agreement_refid | Guid? | | ID khế ước vay |
| loan_agreement_refno | string | | Số chứng từ khế ước vay |
| order_code | string | | Mã đơn hàng (bán hàng) - Thông tin chưa hỗ trợ kết nối |
| order_id | Guid? | | ID đơn hàng - Thông tin chưa hỗ trợ kết nối |
| organization_unit_code | string | | Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị sử dụng - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Thông tin chưa hỗ trợ kết nối |
| project_work_code | string | | Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/Dự án - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| pu_contract_code | string | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | PK hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trích yếu hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_order_ref_detail_id | Guid? | | |
| pu_order_refid | Guid? | | |
| purchase_purpose_id | Guid? | | Mã nhóm hàng hóa dịch vụ |
| pu_voucher_ref_detail_id | Guid? | | RefDetailID chứng từ Mua hàng |
| pu_voucher_refid | Guid? | | RefID chứng từ Mua hàng |
| pu_voucher_refno_finance | string | | Số chứng từ Mua hàng |
| pu_voucher_refno_management | string | | Số chứng từ Mua hàng - Thông tin chưa hỗ trợ kết nối |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK |
| turnover_amount | decimal | | Giá trị hàng hóa, dịch vụ chưa thuế quy đổi |
| turnover_amount_oc | decimal | | Giá trị hàng hóa, dịch vụ chưa thuế |
| un_resonable_cost | bool? | | Chi phí không hợp lý |
| vat_description | string | | |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "voucher_type": 21,
          "org_refid": "21D6C806-B3DD-4308-BEAF-54AA1C8F1D04",
          "org_refcode": "21D6C806-B3DD-4308-BEAF-54AA1C8F1D03",
          "org_refno": "don_mua_hang 54AA1C8F1D04",
          "org_reftype": 1510,
          "org_reftype_name": "đơn mua hàng 1",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
          "discount_type": 2,
          "discount_rate_voucher": 9,
          "inv_date": "{{currentDate}}",
          "is_posted": true,
          "reftype": 301,
          "exchange_rate": 1,
          "employee_id": "9ca66053-c3b9-4edd-90ef-4ed356940a70",
          "employee_name": "Nguyễn Phương Thảo",
          "employee_code": "NV000001",
          "receive_address": "địa điểm giao hàng",
          "other_term": "điều khoản khác",
          "contact_name": "người liên hệ",
          "is_created_pu_contract": false,
          "account_object_name": "nxson - tên khách hàng",
          "account_object_code": "nxson_makh02",
          "account_object_address": "nxson - địa chỉ khách hàng",
          "account_object_tax_code": "0101243150-198",
          "account_object_bank_account": "tk ngân hàng",
          "payment_method": "TM/CK",
          "buyer": "người mua hàng",
          "currency_id": "VND",
          "is_created_savoucher": 1,
          "invoice_type": 0,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn",
          "refdate": "{{currentDate}}",
          "refno": "ĐMH00001",
          "status": 1,
          "receive_date": "{{currentDate}}",
          "journal_memo": "diễn giải",
          "payment_term_id": "993c9f72-6b2a-49e8-9368-c0ae703f25a9",
          "payment_term_name": "nxson - tên điều khoản thanh toán",
          "due_day": 10,
          "detail": [
            {
              "unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "main_unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "sort_order": 1,
              "quantity": 1,
              "main_quantity": 1,
              "unit_price": 20000,
              "main_unit_price": 20000,
              "amount": 20000,
              "amount_oc": 20000,
              "discount_rate": 2,
              "discount_amount": 400,
              "discount_amount_oc": 400,
              "main_convert_rate": 1,
              "vat_rate": -3,
              "other_vat_rate": 3,
              "vat_amount": 588,
              "vat_amount_oc": 588,
              "description": "nxson_diễn giải khi bán",
              "exchange_rate_operator": "*",
              "inventory_item_id": "5ca6dbf1-218a-4172-b6ff-f6e6ac2d13c1",
              "inventory_item_code": "nxson_hh001",
              "inventory_item_type": 0,
              "unit_name": "Bao",
              "main_unit_name": "Bao"
            }
          ]
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Mua dịch vụ — Đẩy yêu cầu sinh chứng từ Mua dịch vụ

`POST /amiskt/v1/save`  (item=postamisktv1save14)

API đẩy yêu cầu sinh chứng từ Mua dịch vụ (voucher_type = 17) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Mua dịch vụ.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Mua dịch vụ). Chi tiết xem Cấu trúc voucher — Mua dịch vụ. _vd: Xem cấu trúc voucher — Mua dịch vụ_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Mua dịch vụ (pu_service)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int? | x | 17 |
| org_refid | String | x | ID của chứng từ dữ liệu gốc |
| org_reftype | Int? | | Loại chứng từ gốc |
| org_refno | String | x | Số chứng từ gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| reftype | Int? | x | Loại chứng từ : 330: Chứng từ mua dịch vụ chưa thanh toán 331: Chứng từ mua dịch vụ - Tiền mặt 332: Chứng từ mua dịch vụ - Ủy nhiệm chi 333: Chứng từ mua dịch vụ - Chuyển khoản 334: Chứng từ mua dịch vụ - Séc tiền mặt |
| reftype_name | String | | Tên loại chứng từ |
| refno | String | | Số chứng từ |
| refno_finance | String | | Số chứng từ Sổ tài chính |
| account_object_address | String | | Địa chỉ người nhận |
| account_object_bank_account | String | | Tài khoản của nhà cung cấp |
| account_object_bank_name | String | | Tên ngân hàng của nhà cung cấp |
| account_object_code | String | | Mã nhà cung cấp |
| account_object_contactname | String | | Người nhận/ Người lĩnh tiền |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên nhà cung cấp |
| bank_account_id | Guid? | | Tài khoản ngân hàng của đơn vị trả tiền |
| bank_account_number | String | | Số tài khoản ngân hàng của đơn vị trả tiền |
| bank_name | String | | Tên ngân hàng đơn vị trả tiền: chỉ sử dụng cho chứng từ chi tiền gửi |
| branch_id | Guid? | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| created_by | String | | Người tạo |
| created_date | DateTime? | | Ngày tạo |
| currency_id | String | | Loại tiền |
| discount_type | Int | | Loại chiết khấu: 0: Không chiết khấu 1: Theo mặt hàng 2: Theo % hóa đơn 3: Số tiền trên tổng số hóa đơn |
| discount_by_invoice_rate | Decimal | | Tỷ lệ chiết khấu theo % hoá đơn |
| due_date | DateTime? | | Ngày thanh toán |
| due_time | Int? | | Hạn thanh toán (bao nhiêu ngày) |
| employee_id | Guid? | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên |
| employee_code | String | | Mã nhân viên |
| exchange_rate | Decimal | | Tỉ giá hối đoái |
| include_invoice | Int? | x | Có đính kèm hóa đơn không? 0: Không kèm hóa đơn; 1: Nhận kèm hóa đơn; 2: Không có hóa đơn |
| is_freight_service | Bool? | | Là chi phí mua hàng |
| is_paid | Bool? | | Đã thanh toán đủ. Với Chưa thanh toán, khi trả hết tiền thì cập nhật = 1 |
| journal_memo | String | | Lý do chi/ Nội dung thanh toán |
| modified_by | String | | Người chỉnh sửa |
| modified_date | DateTime? | | Ngày chỉnh sửa |
| posted_date | DateTime? | | Ngày hạch toán (Chi tiền mặt/ Chứng từ ghi nợ) |
| total_sale_amount_oc | Decimal | x | Tổng tiền hàng nguyên tệ |
| total_sale_amount | Decimal | x | Tổng tiền hàng quy đổi |
| total_amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ |
| total_amount | Decimal | x | Tổng tiền thanh toán quy đổi |
| total_discount_amount_oc | Decimal | x | Chiết khấu nguyên tệ |
| total_discount_amount | Decimal | x | Chiết khấu quy đổi |
| total_vat_amount_oc | Decimal | x | Thuế GTGT nguyên tệ |
| total_vat_amount | Decimal | x | Thuế GTGT quy đổi |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả pu_service_detail |

**Thông tin khác - pu_service**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_object_address_other | string | | |
| account_object_identification_number_other | string | | |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| caba_amount | decimal | | |
| caba_amount_oc | decimal | | |
| cash_book_posted_date | DateTime? | | Ngày ghi sổ thủ quỹ |
| discount_type | int? | | Loại chiết khấu: 0: Không chiết khấu; 1: Chiết khấu theo mặt hàng; 2: Chiết khấu theo % hóa đơn; 3: Chiết khấu theo số tiền trên tổng hóa đơn |
| einvoice_import_type | int? | | Nhập khẩu hóa đơn điện tử của hãng nào |
| einvoice_transaction_id | string | | Mã hóa đơn điện tử Meinvoice (nếu lập từ HDDT) |
| employee_name | string | | Mã nhân viên |
| identification_number | string | | Số CMTND của người liên hệ |
| is_posted_cash_book_finance | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ tài chính) |
| is_posted_cash_book_management | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ quản trị) |
| is_posted_finance | bool? | | Trạng thái ghi sổ Sổ tài chính |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| issue_by | string | | Nơi cấp CMTND người liên hệ |
| issue_date | DateTime? | | Ngày cấp CMTND người liên hệ |
| payment_term_id | Guid? | | Điều kiện thanh toán |
| pu_invoice_refid | Guid? | | RefID của hóa đơn mua dịch vụ |
| refdate | DateTime? | | Ngày chứng từ (Phiếu chi/Chứng từ ghi nợ) |
| refid | Guid? | | PK |
| refno_management | string | | Số chứng từ sổ quản trị (Phiếu chi/Chứng từ ghi nợ) |
| reforder | long? | | Số thứ tự nhập chứng từ |
| reftype | int? | | Loại chứng từ (lấy từ bảng RefType) |
| reftype_name | string | | Tên loại chứng từ |
| seller_tax_code | string | | |
| total_vat_amount_oc | decimal | | |
| transaction_id | string | | |

**Mô tả thông tin pu_service_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| account_object_code | String | | Mã đối tượng |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên đối tượng |
| amount | Decimal | x | Thành tiền quy đổi |
| amount_oc | Decimal | x | Thành tiền nguyên tệ |
| credit_account | String | x | Tài khoản có |
| debit_account | String | x | Tài khoản nợ |
| description | String | x | Tên hàng |
| discount_amount | Decimal | | Tiền chiết khấu quy đổi |
| discount_amount_oc | Decimal | | Tiền chiết khấu nguyên tệ |
| discount_rate | Decimal | | Tỷ lệ chiết khấu |
| inv_date | DateTime? | | Ngày hoá đơn |
| inv_no | String | | Số hoá đơn |
| inv_series | String | | Ký hiệu hoá đơn |
| inv_template_no | String | | Loại hoá đơn |
| is_description | Bool? | | Là dòng diễn giải |
| inventory_item_code | String | x | Mã hàng hoá dịch vụ |
| inventory_item_id | Guid? | x | ID hàng hóa/ vật tư (lấy ở API get_dictionary với data_type = 2) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping được với danh mục |
| inventory_item_name | String | x | Tên hàng hoá dịch vụ |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| purchase_purpose_id | String | x | Mã nhóm hàng hóa dịch vụ Cần truyền purchase_purpose_id tương ứng của mỗi loại để tự động mapping trên hệ thống Amis Kế toán { "purchase_purpose_code": "1", "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8", "purchase_purpose_name": "Hàng hoá, dịch vụ dùng riêng cho SXKD chịu thuế GTGT và sử dụng cho các hoạt động cung cấp hàng hoá, dịch vụ không kê khai, nộp thuế GTGT đủ điều kiện khấu thuế" }, { "purchase_purpose_code": "2", "purchase_purpose_id": "d1609311-93aa-41c3-9d24-020bb6d47af5", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng chung cho SXKD chịu thuế và không chịu thuế đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "3", "purchase_purpose_id": "dcf4c47b-dd5b-4e2b-a524-4dbf6f815339", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng cho dự án đầu tư đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "4", "purchase_purpose_id": "1145d797-1304-446a-8fe9-d8b94f4568e2", "purchase_purpose_name": "Hàng hóa, dịch vụ không đủ điều kiện khấu trừ" }, { "purchase_purpose_code": "5", "purchase_purpose_id": "c1c27910-be49-470e-a9de-f32321b9d12e", "purchase_purpose_name": "Hàng hóa, dịch vụ không phải tổng hợp trên tờ khai 01\/ GTGT" } |
| quantity | Decimal | x | Số lượng |
| sort_order | Int? | x | Thứ tự hiển thị |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price | Decimal | x | Đơn giá |
| vat_account | String | | Tài khoản thuế |
| vat_amount | Decimal | | Tiền thuế quy đổi |
| vat_amount_oc | Decimal | | Tiền thuế nguyên tệ |
| vat_description | String | | Diễn giải thuế |
| vat_rate | Decimal | | Thuế suất: 0 - 0% 5 - 5% 8 - 8% 10 - 10% -1 - KCT -2 - KKKNT -3 - KHAC |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |
| fob_amount | Decimal | | Giá FOB quy đổi |
| fob_amount_oc | Decimal | | Giá FOB nguyên tệ |
| import_tax_account | String | | TK thuế nhập khẩu |
| import_tax_amount | Decimal | | Tiền thuế nhập khẩu quy đổi |
| import_tax_amount_oc | Decimal | | Tiền thuế nhập khẩu nguyên tệ |
| import_tax_rate | Decimal | | % thuế nhập khẩu |
| import_tax_rate_price | Decimal | | Giá tính thuế NK quy đổi = Giá FOB + Phí trước hải quan |
| import_tax_rate_price_origin | Decimal | | Giá tính thuế NK nguyên tệ |
| import_charge_amount | Decimal | | Phí trước hải quan |

**Thông tin khác - pu_serivce_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| cash_out_amount_finance | decimal | | Quy đổi theo tỷ giá xuất quỹ sổ tài chính |
| cash_out_amount_management | decimal | | Quy đổi theo tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_account_number_finance | string | | Tài khoản xử lý chênh lệch tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_account_number_management | string | | Tài khoản xử lý chênh lệch tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_amount_finance | decimal | | Chênh lệch tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_amount_management | decimal | | Chênh lệch tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_vat_amount_finance | decimal | | Chênh lệch tiền thuế |
| cash_out_diff_vat_amount_management | decimal | | Chênh lệch tiền thuế |
| cash_out_exchange_rate_finance | decimal | | Tỷ giá xuất quỹ sổ tài chính |
| cash_out_exchange_rate_management | decimal | | Tỷ giá xuất quỹ sổ quản trị |
| cash_out_vat_amount_finance | decimal | | Tiền thuế quy đổi theo tỷ giá xuất quỹ sổ tài chính |
| cash_out_vat_amount_management | decimal | | Tiền thuế quy đổi theo tỷ giá xuất quỹ sổ quản trị |
| contract_code | string | | Mã/Số hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| expense_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Thông tin chưa hỗ trợ kết nối |
| einvoice_item_name | string | | |
| inward_amount | decimal | | |
| job_code | string | | Mã đối tượng tập hợp chi phí |
| job_id | Guid? | | Tên đối tượng tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| loan_agreement_refid | Guid? | | ID khế ước vay |
| loan_agreement_refno | string | | Số |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "detail": [
            {
              "sort_order": 1,
              "inventory_item_id": "82d4a44c-2cf0-453b-8f34-71401338eaa2",
              "inventory_item_code": "nxson_dv001",
              "description": "nxson - diễn giải khi mua",
              "debit_account": "632",
              "credit_account": "1121",
              "tax_account_object_code": "nxson_ncc01",
              "tax_account_object_name": "nxson nhà cc01",
              "unit_id": "a9886e1c-d5fa-4896-aa66-18de80ecdb5d",
              "unit_name": "Bình",
              "unit_price": 20000,
              "quantity": 1,
              "amount_oc": 20000,
              "amount": 20000,
              "discount_rate": 3,
              "discount_amount_oc": 600,
              "discount_amount": 600,
              "vat_description": "Thuế GTGT - nxson - diễn giải khi mua",
              "vat_rate": -3,
              "other_vat_rate": 4,
              "vat_amount_oc": 776,
              "vat_amount": 776,
              "vat_account": "1331",
              "inv_no": "00000001",
              "inv_date": "{{currentDate}}",
              "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8",
              "purchase_purpose_code": "1",
              "account_object_id": "2c95ae98-a5eb-4b84-a940-33eddd3a8d68",
              "account_object_code": "nxson_ncc01",
              "account_object_name": "nxson nhà cc01",
              "tax_account_object_id": "2c95ae98-a5eb-4b84-a940-33eddd3a8d68",
              "tax_account_object_tax_code": "0101243150-198",
              "tax_account_object_address": "địa chỉ ncc detail"
            }
          ],
          "voucher_type": 17,
          "org_refid": "17866308-d132-496c-8dcd-b48c8caa8781",
          "org_refno": "CK00017",
          "org_reftype": 330,
          "org_reftype_name": "Mua dịch vụ 17",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "employee_id": "2c704672-e532-4386-8570-d1b78dfe2db9",
          "include_invoice": 1,
          "refdate": "{{currentDate}}",
          "posted_date": "{{currentDate}}",
          "is_posted_finance": true,
          "is_paid": true,
          "exchange_rate": 1,
          "discount_by_invoice_rate": 0,
          "total_amount_oc": 20000,
          "total_amount": 20000,
          "total_vat_amount_oc": 776,
          "total_vat_amount": 776,
          "total_discount_amount_oc": 600,
          "total_discount_amount": 600,
          "caba_amount_oc": 20176,
          "caba_amount": 20176,
          "refno_finance": "MDV00001",
          "account_object_id": "2c95ae98-a5eb-4b84-a940-33eddd3a8d68",
          "account_object_code": "nxson_ncc01",
          "account_object_name": "nxson nhà cc01",
          "account_object_address": "địa chỉ ncc",
          "account_object_bank_account": "123456",
          "account_object_bank_name": "acb - tây hồ",
          "currency_id": "VND",
          "account_object_contactname": "người liên hệ",
          "journal_memo": "nội dung thanh toán",
          "bank_account_id": "a840756a-4333-4eae-a1af-3bc127d56771",
          "bank_name": "Ngân hàng TMCP Phương Nam - nxson chi nhánh",
          "bank_account_number": "1111111",
          "discount_type": 1,
          "employee_name": "Nguyễn Xuân Sơn",
          "reftype": 333,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn"
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Mua hàng nhập kho — Đẩy yêu cầu sinh chứng từ Mua hàng nhập kho

`POST /amiskt/v1/save`  (item=postamisktv1save16)

API đẩy yêu cầu sinh chứng từ Mua hàng nhập kho (voucher_type = 18) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Mua hàng nhập kho.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Mua hàng nhập kho). Chi tiết Xem cấu trúc voucher - Mua hàng nhập kho. _vd: Xem cấu trúc voucher - Mua hàng nhập kho_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Mua hàng nhập kho (pu_voucher)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 18 |
| org_refid | String | x | ID của chứng từ dữ liệu gốc |
| org_reftype | Int? | | Loại chứng từ gốc |
| org_refno | String | x | Số chứng từ gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| reftype | Int? | x | Loại chứng từ : 302: Mua hàng trong nước nhập kho chưa thanh toán 307: Mua hàng trong nước nhập kho - Tiền mặt 308: Mua hàng trong nước nhập kho - Ủy nhiệm chi 309: Mua hàng trong nước nhập kho - Chuyển khoản 310: Mua hàng trong nước nhập kho - Séc tiền mặt 312: Mua hàng trong nước không qua kho chưa thanh toán 313: Mua hàng trong nước không qua kho - Tiền mặt 314: Mua hàng trong nước không qua kho - Ủy nhiệm chi 315: Mua hàng trong nước không qua kho - Chuyển khoản 316: Mua hàng trong nước không qua kho - Séc tiền mặt 318: Mua hàng nhập khẩu nhập kho chưa thanh toán 319: Mua hàng nhập khẩu nhập kho - Tiền mặt 320: Mua hàng nhập khẩu nhập kho - Ủy nhiệm chi 321: Mua hàng nhập khẩu nhập kho - Chuyển khoản 322: Mua hàng nhập khẩu nhập kho - Séc tiền mặt 324: Mua hàng nhập khẩu không qua kho chưa thanh toán 325: Mua hàng nhập khẩu không qua kho - Tiền mặt 326: Mua hàng nhập khẩu không qua kho - Ủy nhiệm chi 327: Mua hàng nhập khẩu không qua kho - Chuyển khoản 328: Mua hàng nhập khẩu không qua kho - Séc tiền mặt |
| reftype_name | String | | Tên loại chứng từ |
| refno | String | | Số chứng từ |
| refno_finance | String | | Số chứng từ Sổ tài chính |
| caba_refno_finance | String | | Số chứng từ séc |
| posted_date | DateTime? | x | Ngày hạch toán |
| refdate | DateTime? | x | Ngày chứng từ |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| in_reforder | DateTime? | | Ngày hạch toán |
| in_refdate | DateTime? | | Chưa có |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã nhà cung cấp |
| account_object_address | String | | Địa chỉ nhà cung cấp |
| account_object_contact_name | String | | Người giao hàng |
| discount_type | Int | | Loại chiết khấu: 0: Không chiết khấu 1: Theo mặt hàng 2: Theo % hóa đơn 3: Số tiền trên tổng số hóa đơn |
| discount_by_invoice_rate | Decimal | | Tỷ lệ chiết khấu theo % hoá đơn |
| journal_memo | String | | Diễn giải |
| caba_journal_memo | String | | Lý do chi/ Nội dung thanh toán |
| currency_id | String | x | Loại tiền tệ |
| exchange_rate | Decimal | x | Tỷ giá (mặc định là 1) |
| due_time | Int | | Số ngày được nợ |
| due_date | DateTime? | | Hạn thanh toán |
| document_included | string | | Kèm theo |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên mua hàng |
| total_sale_amount_oc | Decimal | x | Tổng tiền hàng nguyên tệ |
| total_sale_amount | Decimal | x | Tổng tiền hàng quy đổi |
| total_amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ |
| total_amount | Decimal | x | Tổng tiền thanh toán quy đổi |
| total_discount_amount_oc | Decimal | x | Chiết khấu nguyên tệ |
| total_discount_amount | Decimal | x | Chiết khấu quy đổi |
| total_vat_amount_oc | Decimal | x | Thuế GTGT nguyên tệ |
| total_vat_amount | Decimal | x | Thuế GTGT quy đổi |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả pu_voucher_detail |
| pu_invoice | pu_invoice | | Thông tin nhập kho - Xem mô tả pu_invoice |

**Thông tin khác - pu_voucher**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_object_address_other | string | | |
| account_object_bank_account | string | | Tài khoản đơn vị nhận tiền |
| account_object_bank_name | string | | Tên ngân hàng đơn vị nhận tiền |
| account_object_identification_number_other | string | | |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| bank_account_id | Guid? | | Tài khoản ngân hàng của đơn vị trả tiền |
| bank_account_number | string | | Tài khoản chi |
| bank_name | string | | Tên ngân hàng đơn vị trả tiền, chỉ dùng cho chứng từ chi tiền gửi |
| branch_id | Guid? | | Mã chi nhánh |
| caba_amount | decimal | | |
| caba_amount_oc | decimal | | |
| caba_document_included | string | | Tài liệu kèm theo |
| caba_posted_date | DateTime? | | Ngày hạch toán (Phiếu chi) |
| caba_refdate | DateTime? | | Ngày chứng từ (Phiếu chi) |
| caba_refno_finance | string | | Số chứng từ sổ tài chính (Phiếu chi) |
| caba_refno_management | string | | Số chứng từ sổ quản trị (Phiếu chi) |
| cash_book_posted_date | DateTime? | | Ngày ghi sổ thủ quỹ |
| created_by | string | | |
| created_date | DateTime? | | |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| einvoice_import_type | int? | | Loại hóa đơn điện tử nhập khẩu lập chứng từ |
| einvoice_transaction_id | string | | Mã tra cứu hóa đơn điện tử nếu lập chứng từ mua hàng từ hóa đơn điện tử |
| identification_number | string | | Số CMTND của người liên hệ |
| in_reforder | DateTime? | | |
| inventory_posted_date | DateTime? | | Ngày ghi sổ kho |
| is_posted_cash_book_finance | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ tài chính) |
| is_posted_cash_book_management | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ quản trị) |
| is_posted_inventory_book_finance | bool? | | Trạng thái ghi sổ thủ kho (Sổ tài chính) |
| is_posted_inventory_book_management | bool? | | Trạng thái ghi sổ thủ kho (Sổ quản trị) |
| is_pu_lot_voucher | bool? | | |
| issue_by | string | | Nơi cấp CMTND người liên hệ |
| issue_date | DateTime? | | Ngày cấp CMTND người liên hệ |
| modified_by | string | | |
| modified_date | DateTime? | | |
| paid_status | int? | | Trạng thái thanh toán: 0 = Chưa thanh toán; 1 = Thanh toán một phần; 2 = Đã thanh toán |
| payment_term_id | Guid? | | Điều kiện thanh toán |
| pu_invoice_refid | Guid? | | RefID của hóa đơn mua hàng |
| receiver | string | | Người nhận (Phiếu chi)/Người lĩnh tiền (Séc tiền mặt) |
| total_custom_before_amount | decimal | | Tổng phí trước hải quan |
| total_freight_amount | decimal | | Tổng phí vận chuyển quy đổi |
| total_import_tax_amount | decimal | | Tổng tiền thuế nhập khẩu quy đổi |
| total_import_tax_amount_oc | decimal | | Tổng tiền thuế nhập khẩu |
| total_inward_amount | decimal | | Tổng giá trị nhập kho quy đổi |
| total_special_consume_tax_amount | decimal | | Tổng tiền thuế tiêu thụ đặc biệt quy đổi |
| total_special_consume_tax_amount_oc | decimal | | Thuế tiêu thụ đặc biệt |

**Mô tả thông tin pu_voucher_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| inventory_item_id | Guid? | x | ID hàng hóa/ vật tư (lấy ở API get_dictionary với data_type = 2) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping được với danh mục |
| inventory_item_code | String | x | Mã vật tư |
| inventory_item_name | String | x | Tên vật tư |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| purchase_purpose_id | String | x | Mã nhóm hàng hóa dịch vụ Cần truyền purchase_purpose_id tương ứng của mỗi loại để tự động mapping trên hệ thống Amis Kế toán { "purchase_purpose_code": "1", "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8", "purchase_purpose_name": "Hàng hoá, dịch vụ dùng riêng cho SXKD chịu thuế GTGT và sử dụng cho các hoạt động cung cấp hàng hoá, dịch vụ không kê khai, nộp thuế GTGT đủ điều kiện khấu thuế" }, { "purchase_purpose_code": "2", "purchase_purpose_id": "d1609311-93aa-41c3-9d24-020bb6d47af5", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng chung cho SXKD chịu thuế và không chịu thuế đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "3", "purchase_purpose_id": "dcf4c47b-dd5b-4e2b-a524-4dbf6f815339", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng cho dự án đầu tư đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "4", "purchase_purpose_id": "1145d797-1304-446a-8fe9-d8b94f4568e2", "purchase_purpose_name": "Hàng hóa, dịch vụ không đủ điều kiện khấu trừ" }, { "purchase_purpose_code": "5", "purchase_purpose_id": "c1c27910-be49-470e-a9de-f32321b9d12e", "purchase_purpose_name": "Hàng hóa, dịch vụ không phải tổng hợp trên tờ khai 01\/ GTGT" } |
| sort_order | Int? | x | Thứ tự sắp xếp các dòng chi tiết |
| quantity | Decimal | x | Số lượng |
| unit_price | Decimal | x | Đơn giá |
| amount_oc | Decimal | x | Thành tiền nguyên tệ |
| amount | Decimal | x | Thành tiền quy đổi |
| import_charge_exchange_rate | Decimal | | Tỷ giá hải quan |
| import_tax_rate_price | Decimal | | Giá tính thuế NK = Giá FOB + Phí trước hải quan |
| vat_rate | Decimal | | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |
| vat_amount_oc | Decimal | | Tiền thuế nguyên tệ |
| vat_amount | Decimal | | Tiền thuế quy đổi |
| discount_rate | Decimal | | Tỷ lệ chiết khấu |
| discount_amount_oc | Decimal | | Tiền chiết khấu nguyên tệ |
| discount_amount | Decimal | | Tiền chiết khấu quy đổi |
| fob_amount_oc | Decimal | | Giá FOB ngoại tệ |
| fob_amount | Decimal | | Giá FOB |
| inward_amount | Decimal | | Giá trị nhập kho/ Tổng giá trị HHDV (Mua hàng ko qua kho) |
| description | String | x | Tên hàng |
| vat_account | String | | TK thuế GTGT |
| stock_id | Guid? | x | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| stock_code | String | x | Mã kho hàng |
| debit_account | String | x | Tài khoản Nợ |
| credit_account | String | x | Tài khoản Có |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính |
| main_unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị tính chính |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính chính |
| inventory_resale_type_id | Int | x | Hàng hóa giữ hộ/ bán hộ |
| lot_no | String | | Số lô |
| expiry_date | DateTime? | | Hạn dùng |
| | String | | ID công trình - có thể chỉ cần dùng project_work_code để mapping với danh mục |
| | String | | Mã công trình |
| | String | | Tên công trình |

**Thông tin khác - pu_voucher_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | string | | Tên tài khoản |
| account_object_address | string | | Địa chỉ |
| account_object_code | string | | |
| account_object_id | Guid? | | |
| account_object_name | string | | Tên đối tượng |
| allocation_rate | decimal | | |
| allocation_rate_import | decimal | | |
| allocation_rate_import_origin_currency | decimal | | |
| amount | decimal | | Thành tiền quy đổi |
| amount_oc | decimal | | Thành tiền |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| cash_out_amount_finance | decimal | | Quy đổi theo Tỷ giá xuất quỹ sổ tài chính |
| cash_out_amount_management | decimal | | Quy đổi theo Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_account_number_finance | string | | Tài khoản xử lý chênh lệch Tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_account_number_management | string | | Tài khoản xử lý chênh lệch Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_amount_finance | decimal | | Chênh lệch Tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_amount_management | decimal | | Chênh lệch Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_vat_amount_finance | decimal | | Chênh lệch tiền thuế |
| cash_out_diff_vat_amount_management | decimal | | Chênh lệch tiền thuế |
| cash_out_exchange_rate_finance | decimal | | Tỷ giá xuất quỹ sổ tài chính |
| cash_out_exchange_rate_management | decimal | | Tỷ giá xuất quỹ sổ quản trị |
| cash_out_vat_amount_finance | decimal | | Tiền thuế quy đổi theo Tỷ giá xuất quỹ sổ tài chính |
| cash_out_vat_amount_management | decimal | | Tiền thuế quy đổi theo Tỷ giá xuất quỹ sổ quản trị |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| credit_account | string | | TK Có |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| date_enough_tax_payment | DateTime? | | Ngày nộp đủ thuế: trường hợp không nộp thuế là ngày ghi sổ của chứng từ mua hàng; trường hợp nộp thuế một hóa đơn là ngày muộn nhất của chứng từ nộp thuế mà số tiền nộp đã đủ |
| debit_account | string | | TK Nợ |
| deduction_debit_account | string | | TK đối ứng thuế GTGT |
| description | string | | Tên hàng |
| discount_amount | decimal | | Tiền chiết khấu quy đổi |
| discount_amount_oc | decimal | | Tiền chiết khấu |
| discount_rate | decimal | | Tỉ lệ chiết khấu |
| einvoice_item_name | string | | |
| environmental_tax_account | string | | |
| environmental_tax_amount | decimal | | |
| environmental_tax_amount_oc | decimal | | |
| exchange_rate_operator | string | | Toán tử quy đổi *=nhân;/=chia |
| expense_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expiry_date | DateTime? | | Hạn sử dụng |
| fob_amount | decimal | | Giá FOB |
| fob_amount_oc | decimal | | Giá FOB ngoại tệ |
| freight_amount | decimal | | Chi phí mua hàng/Phí hàng về kho quy đổi |
| import_charge_amount | decimal | | Phí trước hải quan |
| import_charge_before_custom_amount_allocated | decimal | | |
| import_charge_before_custom_amount_main_currency | decimal | | Phí trước hải quan bằng đồng tiền hạch toán |
| import_charge_before_custom_amount_oc | decimal | | Phí trước hải quan bằng ngoại tệ |
| import_charge_exchange_rate | decimal | | Tỷ giá hải quan |
| import_tax_account | string | | TK thuế nhập khẩu |
| import_tax_amount | decimal | | Tiền thuế nhập khẩu quy đổi |
| import_tax_amount_oc | decimal | | Tiền thuế nhập khẩu |
| import_tax_rate | decimal | | % Thuế nhập khẩu |
| import_tax_rate_price | decimal | | Giá tính thuế NK = Giá FOB + Phí trước hải quan |
| in_production_order_refid | Guid? | | ID lệnh sản xuất |
| inv_date | DateTime? | | |
| is_description | bool? | | Là dòng diễn giải |
| inventory_item_code | string | | Mã hàng |
| inventory_item_id | Guid? | | ID hàng hóa (nếu thông tin is_description = false thì không được bỏ trống thông tin này) |
| inventory_item_name | string | | Tên hàng trên danh mục |
| inventory_resale_type_id | int? | | Hàng hóa giữ hộ, bán hộ |
| inv_no | string | | |
| inv_series | string | | |
| inv_template_no | string | | |
| inward_amount | decimal | | Giá trị nhập kho/Tổng giá trị HHDV (Mua hàng không qua kho) quy đổi |
| job_code | string | | Mã ĐT Tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_id | Guid? | | Đối tượng THCP |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| loan_agreement_refid | Guid? | | ID khế ước vay |
| loan_agreement_refno | string | | Số chứng từ khế ước vay |
| lot_no | string | | Số lô |
| main_convert_rate | decimal | | Tỷ lệ chuyển đổi ra đơn vị chính |
| main_quantity | decimal | | Số lượng theo đơn vị chính |
| main_unit_id | Guid? | | Đơn vị tính chính |
| main_unit_name | string | | |
| main_unit_price | decimal | | Đơn giá theo đơn vị chính |
| order_code | string | | Mã đơn hàng (bán hàng) |
| order_id | Guid? | | Id Đơn hàng |
| organization_unit_code | string | | Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị sử dụng - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| panel_height_quantity | decimal | | Chiều cao |
| panel_length_quantity | decimal | | Chiều dài |
| panel_quantity | decimal | | Lượng |
| panel_radius_quantity | decimal | | Bán kính |
| panel_width_quantity | decimal | | Chiều rộng |
| product_code | string | | Mã thành phẩm của lệnh sản xuất |
| product_id | Guid? | | Thành phẩm |
| production_id | Guid? | | |
| project_work_code | string | | Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/Dự án - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| pu_contract_code | string | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | PK hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_ref_detail_id | Guid? | | ID dòng detail hợp đồng mua được chọn - Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trích yếu hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_invoice_refid | Guid? | | ID của hóa đơn nhận (lấy dữ liệu cho dễ dàng khi ghi sổ TaxLedger) - Thông tin chưa hỗ trợ kết nối |
| pu_order_ref_detail_id | Guid? | | ID chi tiết đơn mua hàng |
| pu_order_refid | Guid? | | Số đơn mua hàng |
| purchase_purpose_code | string | | |
| purchase_purpose_id | Guid? | | Mã nhóm hàng hóa dịch vụ |
| quantity | decimal | | Số lượng |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK |
| sort_order | int? | | Thứ tự sắp xếp các dòng chi tiết |
| special_consume_tax_account | string | | Tài khoản thuế tiêu thụ đặc biệt |
| special_consume_tax_amount | decimal | | Thuế tiêu thụ đặc biệt quy đổi |
| special_consume_tax_amount_oc | decimal | | Thuế tiêu thụ đặc biệt |
| special_consume_tax_rate | decimal | | % Thuế tiêu thụ đặc biệt |
| stock_code | string | | |
| stock_id | Guid? | | Kho |
| tax_account_object_address | string | | |
| tax_account_object_code | string | | Mã nhà cung cấp |
| tax_account_object_id | Guid? | | |
| tax_account_object_name | string | | |
| tax_account_object_tax_code | string | | |
| unit_id | Guid? | | Đơn vị tính |
| unit_name | string | | |
| unit_price | decimal | | Đơn giá quy đổi |
| unit_price_after_tax | decimal | | Đơn giá sau thuế |
| un_resonable_cost | bool? | | Chi phí không hợp lý |
| vat_account | string | | TK thuế GTGT |
| vat_amount | decimal | | Tiền thuế GTGT quy đổi |
| vat_amount_oc | decimal | | |
| vat_description | string | | |
| vat_rate | decimal | | Thuế suất GTGT |

**Mô tả thông tin pu_invoice**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã nhà cung cấp |
| account_object_name | String | | Tên nhà cung cấp/ khách hàng/ cán bộ |
| account_object_address | String | | Địa chỉ người nhận |
| account_object_tax_code | String | | Mã số thuế người nhận |
| refdate | Datetime | x | Ngày chứng từ (Chi tiền mặt/ Chứng từ ghi nợ) |
| posted_date | Datetime | x | Ngày hạch toán (Chi tiền mặt/ Chứng từ ghi nợ) |
| inv_date | Datetime | x | Ngày hóa đơn |
| reftype | Int | x | Loại chứng từ 3400: Nhận hóa đơn mua hàng hóa |
| include_invoice | Int | x | Có đính kèm hóa đơn không? 0: Không kèm hóa đơn; 1: Nhận kèm hóa đơn; 2: Không có hóa đơn |
| inv_template_no | String | x | Mẫu số hóa đơn |
| inv_series | String | x | Ký hiệu hóa đơn |
| inv_no | String | x | Số hóa đơn |
| total_turnover_amount | Decimal | | Tổng tiền thanh toán quy đổi |
| total_turnover_amount_oc | Decimal | | Tổng tiền thanh toán nguyên tệ |
| total_vat_amount | Decimal | | Tổng tiền thuế quy đổi |
| total_vat_amount_oc | Decimal | | Tổng tiền thuế nguyên tệ |
| exchange_rate | Decimal | | Tỷ giá (mặc định là 1) |
| is_paid | Bool | | Đánh dấu thanh toán đủ |
| refno_finance | String | | Số chứng từ sổ tài chính (Phiếu chi/Chứng từ ghi nợ) |
| currency_id | String | | Đồng tiền thanh toán |
| inv_link_code | String | | Mã tra cứu hóa đơn |
| inv_link | String | | Đường dẫn tra cứu |

**Body ví dụ**
```json
{
      "org_company_code": "thegioibang",
      "voucher": [
        {
          "voucher_type": "18",
          "org_refid": "61afaa5a-9e03-4d51-a2a4-83e7939393ec",
          "org_reftype": 1510,
          "branch_id": "1f226249-bd04-4ac4-bbc9-64a8651356b8",
          "reftype": 302,
          "account_object_code": "NCC00449",
          "account_object_name": "Công Ty TNHH Thiết Bị giáo dục Tân Hà",
          "account_object_address": "KCN Chỉ Đạo Văn Lâm Hưng Yên",
          "include_invoice": 1,
          "caba_refdate": "2025-02-28 11:19:00",
          "caba_posted_date": "2025-02-28 11:19:00",
          "refdate": "2025-02-28 11:19:00",
          "posted_date": "2025-02-28 11:19:00",
          "in_reforder": "2025-02-28 11:19:00",
          "due_time": "6",
          "due_date": "2025-03-06 11:19:00.000",
          "discount_type": 0,
          "discount_rate_voucher": 0,
          "journal_memo": "",
          "exchange_rate": 1,
          "created_date": "2025-02-28 11:19:00",
          "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8",
          "modified_date": "2025-02-28 11:19:00",
          "total_amount_oc": "1950000.0000",
          "total_amount": "1950000.0000",
          "total_sale_amount_oc": "2145000.0000",
          "total_sale_amount": "2145000.0000",
          "total_vat_amount_oc": ".0000",
          "total_vat_amount": ".0000",
          "pu_invoice": {
            "branch_id": "1f226249-bd04-4ac4-bbc9-64a8651356b8",
            "refdate": "2025-02-28 11:19:00",
            "posted_date": "2025-02-28 11:19:00",
            "inv_date": "2025-02-28 11:19:00",
            "is_posted_finance": true,
            "include_invoice": 1,
            "is_paid": false,
            "exchange_rate": 1,
            "account_object_code": "NCC00449",
            "account_object_name": "Công Ty TNHH Thiết Bị giáo dục Tân Hà",
            "account_object_address": "KCN Chỉ Đạo Văn Lâm Hưng Yên",
            "reftype": 3400
          },
          "detail": [
            {
              "unit_id": "cc42da20-c03e-4f60-b083-e6175f12de3c",
              "sort_order": 0,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Bàn Chuẩn bị áp tường 840x765x900mm",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Bàn Chuẩn bị áp tường 840x765x900mm",
              "inventory_item_code": "BATPCB13",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Bảng",
              "main_unit_name": "Bảng",
              "stock_code": "HY"
            },
            {
              "unit_id": "3a3d4460-f54b-46b5-a26a-cd416a020fa7",
              "sort_order": 1,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "18.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Bàn học sinh bàn tam giác, kt: 332x484x865 x cao 720, mặt bàn Phenonic 12mm",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Bàn học sinh bàn tam giác, kt: 332x484x865 x cao 720, mặt bàn Phenonic 12mm",
              "inventory_item_code": "BHT324886P000",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Chiếc",
              "main_unit_name": "Chiếc",
              "stock_code": "HY"
            },
            {
              "unit_id": "cc42da20-c03e-4f60-b083-e6175f12de3c",
              "sort_order": 2,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Bàn Chuẩn bị áp tường 5800x750x900mm",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Bàn Chuẩn bị áp tường 5800x750x900mm",
              "inventory_item_code": "BATPCB14",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Bảng",
              "main_unit_name": "Bảng",
              "stock_code": "HY"
            },
            {
              "unit_id": "cc42da20-c03e-4f60-b083-e6175f12de3c",
              "sort_order": 3,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Bàn thí nghiệm giáo viên 1800x750x900mm",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Bàn thí nghiệm giáo viên 1800x750x900mm",
              "inventory_item_code": "BTNGVPHS03",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Bảng",
              "main_unit_name": "Bảng",
              "stock_code": "HY"
            },
            {
              "unit_id": "cc42da20-c03e-4f60-b083-e6175f12de3c",
              "sort_order": 4,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Bàn chậu rửa kt 3000x600x850 (3 modul)",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Bàn chậu rửa kt 3000x600x850 (3 modul)",
              "inventory_item_code": "BTNCR6008503000",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Bảng",
              "main_unit_name": "Bảng",
              "stock_code": "HY"
            },
            {
              "unit_id": "71112249-98ce-4334-a06d-34736155fa35",
              "sort_order": 5,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "6.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Ổ cắm âm sàn sino amigo SPU-1SE - ổ cắm đôi ba chấu",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Ổ cắm âm sàn sino amigo SPU-1SE - ổ cắm đôi ba chấu",
              "inventory_item_code": "VE0028",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Cái",
              "main_unit_name": "Cái",
              "stock_code": "HY"
            },
            {
              "unit_id": "3a3d4460-f54b-46b5-a26a-cd416a020fa7",
              "sort_order": 6,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "30.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Ghế học sinh Maya cố định, chân cao 450mm, màu xanh táo",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Ghế học sinh Maya cố định, chân cao 450mm, màu xanh táo",
              "inventory_item_code": "GMAYA450GREENAPPLE",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Chiếc",
              "main_unit_name": "Chiếc",
              "stock_code": "HY"
            },
            {
              "unit_id": "3a3d4460-f54b-46b5-a26a-cd416a020fa7",
              "sort_order": 7,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "2.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Tủ gỗ kt 450X1123X1077, Gồm 6 hộc nhựa PP cao 150mm và 9 hộc nhựa PP cao 200mm, cánh kính có khoá",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Tủ gỗ kt 450X1123X1077, Gồm 6 hộc nhựa PP cao 150mm và 9 hộc nhựa PP cao 200mm, cánh kính có khoá",
              "inventory_item_code": "TUGO45011231077",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Chiếc",
              "main_unit_name": "Chiếc",
              "stock_code": "HY"
            },
            {
              "unit_id": "3a3d4460-f54b-46b5-a26a-cd416a020fa7",
              "sort_order": 8,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Gia công sửa chữa",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Gia công sửa chữa",
              "inventory_item_code": "9000391",
              "inventory_item_type": 0,
              "inventory_item_description": "Thi công LĐ",
              "unit_name": "Chiếc",
              "main_unit_name": "Chiếc",
              "stock_code": "HY"
            },
            {
              "unit_id": "cc42da20-c03e-4f60-b083-e6175f12de3c",
              "sort_order": 9,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Bàn giáo viên cố định hình chữ nhật, kt 1200x500x750, mặt phủ nhựa PVC màu vân gỗ trắng",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Bàn giáo viên cố định hình chữ nhật, kt 1200x500x750, mặt phủ nhựa PVC màu vân gỗ trắng",
              "inventory_item_code": "BGV051275H00",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Bảng",
              "main_unit_name": "Bảng",
              "stock_code": "HY"
            },
            {
              "unit_id": "3a3d4460-f54b-46b5-a26a-cd416a020fa7",
              "sort_order": 10,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "9.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Bàn học sinh hình chữ nhật, kt: 600x800x cao720, mặt bàn Phenonic 12mm",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Bàn học sinh hình chữ nhật, kt: 600x800x cao720, mặt bàn Phenonic 12mm",
              "inventory_item_code": "BCN600800720P000",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Chiếc",
              "main_unit_name": "Chiếc",
              "stock_code": "HY"
            },
            {
              "unit_id": "cc42da20-c03e-4f60-b083-e6175f12de3c",
              "sort_order": 11,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Tủ đựng hóa chất dễ cháy kt 1650x1090x450 mm",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Tủ đựng hóa chất dễ cháy kt 1650x1090x450 mm",
              "inventory_item_code": "TDHCDC",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Bảng",
              "main_unit_name": "Bảng",
              "stock_code": "HY"
            },
            {
              "unit_id": "3a3d4460-f54b-46b5-a26a-cd416a020fa7",
              "sort_order": 12,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "2.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "Xe đẩy máy in 3D, KT: 500x745x1010",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Xe đẩy máy in 3D, KT: 500x745x1010",
              "inventory_item_code": "BXEDAY3D5007451010",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Chiếc",
              "main_unit_name": "Chiếc",
              "stock_code": "HY"
            },
            {
              "unit_id": "cc42da20-c03e-4f60-b083-e6175f12de3c",
              "sort_order": 13,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": "1950000.0000",
              "amount_oc": "1950000.0000",
              "amount": "1950000.0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "10.0",
              "vat_amount_oc": "195000.0000",
              "vat_amount": "195000.0000",
              "vat_account": "",
              "description": "Quạt hút chịu ACID HF-100P",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "Quạt hút chịu ACID HF-100P",
              "inventory_item_code": "QHCA03",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Bảng",
              "main_unit_name": "Bảng",
              "stock_code": "HY"
            },
            {
              "unit_id": "cc42da20-c03e-4f60-b083-e6175f12de3c",
              "sort_order": 14,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "GIÁ NGĂN KÉO ĐỰNG DỤNG CỤ kt 450x1070x1150",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "GIÁ NGĂN KÉO ĐỰNG DỤNG CỤ kt 450x1070x1150",
              "inventory_item_code": "GNK04",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Bảng",
              "main_unit_name": "Bảng",
              "stock_code": "HY"
            },
            {
              "unit_id": "cc42da20-c03e-4f60-b083-e6175f12de3c",
              "sort_order": 15,
              "inv_date": "2025-02-28 11:19:00",
              "quantity": "1.0",
              "unit_price": ".0000",
              "amount_oc": ".0000",
              "amount": ".0000",
              "discount_rate": "0.0",
              "discount_amount_oc": ".0000",
              "discount_amount": ".0000",
              "vat_rate": "8.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "description": "TỦ GIÁ TREO ÁO BLUE, KT 2.000 mm, sâu: 500mm, cao 1800 mm",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_name": "TỦ GIÁ TREO ÁO BLUE, KT 2.000 mm, sâu: 500mm, cao 1800 mm",
              "inventory_item_code": "TGTAO03",
              "inventory_item_type": 0,
              "inventory_item_description": "",
              "unit_name": "Bảng",
              "main_unit_name": "Bảng",
              "stock_code": "HY"
            }
          ]
        }
      ]
    }
```

### Chứng từ › Trả lại hàng mua — Đẩy yêu
 cầu sinh chứng từ Trả lại hàng mua

`POST /amiskt/v1/save`  (item=postamisktv1save5)

API đẩy yêu cầu sinh chứng từ Trả lại hàng mua (voucher_type = 16) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Trả lại hàng mua.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Trả lại hàng mua). Chi tiết xem Xem cấu trúc voucher — Trả lại hàng mua _vd: Xem cấu trúc voucher — Trả lại hàng mua_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Trả lại hàng mua (pu_return)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int? | x | 16 |
| org_refid | String | x | ID của chứng từ dữ liệu gốc |
| org_reftype | Int? | | Loại chứng từ gốc |
| org_refno | String | x | Số chứng từ gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| account_object_code | String | x | Mã đối tượng |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên đối tượng |
| branch_id | Guid? | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| ca_refno_finance | String | | Số chứng từ sổ tài chính (Chi tiền mặt) |
| created_by | String | | Người tạo |
| created_date | DateTime? | | Ngày tạo |
| currency_id | String | | Loại tiền |
| employee_code | String | | Mã nhân viên mua hàng |
| employee_id | Guid? | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên mua hàng |
| exchange_rate | Int? | | Tỉ giá hối đoái |
| in_reforder | DateTime? | | Ngày xuất kho |
| is_invoice_exported | Bool? | | Đã xuất hóa đơn |
| is_posted_finance | Bool? | | Trạng thái ghi sổ Sổ tài chính |
| journal_memo | String | | Lý do xuất (Phiếu xuất)/ Diễn giải (Chứng từ ghi nợ) |
| modified_by | String | | Người chỉnh sửa |
| modified_date | DateTime? | | Ngày chỉnh sửa |
| payer | String | | Người nộp |
| payer_address | String | | Địa chỉ người nộp, địa chỉ bên tab Thu tiền mặt |
| posted_date | DateTime? | x | Ngày hạch toán (Phiếu xuất/ Chứng từ ghi nợ) |
| receiver | String | | Người nhận hàng (Phiếu xuất) |
| receiver_address | String | | Địa chỉ người nhận hàng, nhà cung cấp |
| refdate | DateTime? | x | Ngày chứng từ (Phiếu xuất/ Chứng từ ghi nợ) |
| refno_finance | String | | Số chứng từ sổ tài chính (Phiếu xuất/ Chứng từ ghi nợ) |
| reftype | Int? | | Loại chứng từ 3030: Hàng mua trả lại - Giảm trừ công nợ 3031: Hàng mua trả lại - Tiền mặt 3032: Hàng mua trả lại - Giảm trừ công nợ - Không qua kho 3033: Hàng mua trả lại - Tiền mặt - Không qua kho |
| reftype_name | String | | Tên loại chứng từ |
| ca_document_included | String | | Kèm theo chứng từ gốc Thu tiền mặt |
| out_document_included | String | | Kèm theo chứng từ gốc phiếu xuất |
| total_sale_amount_oc | Decimal | x | Tổng tiền hàng nguyên tệ |
| total_sale_amount | Decimal | x | Tổng tiền hàng quy đổi |
| total_amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ |
| total_amount | Decimal | x | Tổng tiền thanh toán quy đổi |
| total_discount_amount_oc | Decimal | x | Chiết khấu nguyên tệ |
| total_discount_amount | Decimal | x | Chiết khấu quy đổi |
| total_vat_amount_oc | Decimal | x | Thuế GTGT nguyên tệ |
| total_vat_amount | Decimal | x | Thuế GTGT quy đổi |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả pu_return_detail |
| sa_invoice | sa_invoice | | Thông tin hóa đơn - Xem mô tả sa_invoice |

**Thông tin khác - pu_return**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| caba_amount | decimal | | |
| caba_amount_oc | decimal | | |
| ca_document_included | string | | Tài liệu kèm theo trên phiếu thu |
| ca_journal_memo | string | | Lý do nộp |
| ca_posted_date | DateTime? | | Ngày hạch toán (Phiếu chi) |
| ca_refdate | DateTime? | | Ngày chứng từ (Phiếu chi) |
| ca_refno_finance | string | | Số chứng từ sổ tài chính (Phiếu chi) |
| ca_refno_management | string | | Số chứng từ sổ quản trị (Phiếu chi) |
| cash_book_posted_date | DateTime? | | Ngày ghi sổ thủ quỹ |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| in_reforder | DateTime? | | |
| inventory_posted_date | DateTime? | | Ngày ghi sổ kho |
| is_posted_cash_book_finance | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ tài chính) |
| is_posted_cash_book_management | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ quản trị) |
| is_posted_inventory_book_finance | bool? | | Trạng thái ghi sổ thủ kho (Sổ tài chính) |
| is_posted_inventory_book_management | bool? | | Trạng thái ghi sổ thủ kho (Sổ quản trị) |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| inv_info_type | int? | | Loại thông tin hóa đơn điều chỉnh. 1 - Người bán xuất hóa đơn điều chỉnh; 2 - Không có hóa đơn; 3 - Người mua xuất hóa đơn |
| out_document_included | string | | Tài liệu kèm theo trên phiếu xuất |
| payer | string | | Người nộp |
| payer_address | string | | Địa chỉ người nộp, địa chỉ bên tab phiếu thu |
| receiver_address | string | | Địa chỉ người nhận hàng, nhà cung cấp |
| sa_invoice_refid | Guid? | | ID của hóa đơn xuất |
| total_amount | decimal | | Tổng tiền Sổ tài chính |
| total_amount_oc | decimal | | Tổng tiền Sổ tài chính |
| total_vat_amount | decimal | | Tổng tiền thuế quy đổi Sổ tài chính |
| total_vat_amount_oc | decimal | | Tiền thuế GTGT nguyên tệ Sổ tài chính |

**Mô tả thông tin pu_return_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| amount | Decimal | x | Thành tiền quy đổi |
| amount_oc | Decimal | x | Thành tiền |
| bank_account_id | Guid? | | ID tài khoản ngân hàng |
| bank_account_number | String | | Số tài khoản ngân hàng |
| bank_name | String | | Tên chi nhánh ngân hàng |
| credit_account | String | x | TK Có |
| debit_account | String | x | TK Nợ |
| description | String | x | Tên hàng |
| discount_amount | Decimal | | Tiền chiết khấu quy đổi |
| discount_amount_oc | Decimal | | Tiền chiết khấu |
| discount_rate | Decimal | | Tỷ lệ chiết khấu |
| exchange_rate_operator | String | x | Toán tử quy đổi *=nhân; / =chia (mặc định k truyền là nhân) |
| is_description | Bool? | | Là dòng diễn giải |
| inventory_item_code | String | x | ID vật tư/hàng hóa |
| inventory_item_id | Guid? | x | ID hàng hóa/ Vật tư (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_name | String | x | Tên hàng trên danh mục |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| inventory_resale_type_id | Int? | x | Hàng hóa ký gửi, bán hộ 1: Hàng hóa giữ hộ, gia công 2: Hàng hóa bán hộ, ký gửii |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính |
| main_unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị tính chính |
| main_unit_price | Decimal | x | Đơn giá theo đơn vị chính (Sổ tài chính) |
| purchase_purpose_id | String | x | Mã nhóm hàng hóa dịch vụ Cần truyền purchase_purpose_id tương ứng của mỗi loại để tự động mapping trên hệ thống Amis Kế toán { "purchase_purpose_code": "1", "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8", "purchase_purpose_name": "Hàng hoá, dịch vụ dùng riêng cho SXKD chịu thuế GTGT và sử dụng cho các hoạt động cung cấp hàng hoá, dịch vụ không kê khai, nộp thuế GTGT đủ điều kiện khấu thuế" }, { "purchase_purpose_code": "2", "purchase_purpose_id": "d1609311-93aa-41c3-9d24-020bb6d47af5", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng chung cho SXKD chịu thuế và không chịu thuế đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "3", "purchase_purpose_id": "dcf4c47b-dd5b-4e2b-a524-4dbf6f815339", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng cho dự án đầu tư đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "4", "purchase_purpose_id": "1145d797-1304-446a-8fe9-d8b94f4568e2", "purchase_purpose_name": "Hàng hóa, dịch vụ không đủ điều kiện khấu trừ" }, { "purchase_purpose_code": "5", "purchase_purpose_id": "c1c27910-be49-470e-a9de-f32321b9d12e", "purchase_purpose_name": "Hàng hóa, dịch vụ không phải tổng hợp trên tờ khai 01\/ GTGT" } |
| quantity | Decimal | x | Số lượng |
| sort_order | Int? | x | Thứ tự sắp xếp các dòng chi tiết |
| stock_code | String | x | ID kho |
| stock_id | Guid? | x | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price | Decimal | x | Đơn giá |
| vat_account | String | | Tài khoản thuế |
| vat_amount | Decimal | | Tiền thuế quy đổi |
| vat_amount_oc | Decimal | | Tiền thuế |
| vat_description | String | | Diễn giải thuế |
| vat_rate | Decimal | | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |
| lot_no | String | | Số lô |
| expiry_date | DateTime? | | Hạn dùng |
| | String | | ID công trình - có thể chỉ cần dùng project_work_code để mapping với danh mục |
| | String | | Mã công trình |
| | String | | Tên công trình |

**Thông tin khác - pu_return_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| confronting_ref_detail_id | Guid? | | RefDetailID của chứng từ Nhập đối trừ |
| confronting_refid | Guid? | | RefID của chứng từ Nhập đối trừ |
| confronting_refno_finance | string | | Số chứng từ đối trừ |
| confronting_refno_management | string | | Số chứng từ đối trừ |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| expense_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| in_production_order_refid | Guid? | | |
| job_code | string | | Mã ĐT Tập hợp chi phí |
| job_id | Guid? | | Đối tượng THCP - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| order_code | string | | Mã đơn hàng (bán hàng) |
| order_id | Guid? | | Id đơn hàng |
| organization_unit_code | string | | Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị sử dụng (Phòng ban trong cơ cấu tổ chức) - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| panel_height_quantity | decimal | | Chiều cao |
| panel_length_quantity | decimal | | Chiều dài |
| panel_quantity | decimal | | Lượng |
| panel_radius_quantity | decimal | | Bán kính |
| panel_width_quantity | decimal | | Chiều rộng |
| product_code | string | | |
| product_id | Guid? | | Thành phẩm |
| production_id | Guid? | | |
| pu_contract_code | string | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | PK hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_ref_detail_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trích yếu hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_order_ref_detail_id | Guid? | | ID chi tiết đơn mua hàng |
| pu_order_refid | Guid? | | Số đơn mua hàng |
| pu_voucher_inv_date | DateTime? | | |
| pu_voucher_inv_no | string | | |
| pu_voucher_ref_detail_id | Guid? | | ID chi tiết chứng từ mua hàng |
| pu_voucher_refid | Guid? | | ID của chứng từ mua hàng |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK |
| sa_invoice_refid | Guid? | | ID của hóa đơn xuất (mục đích dễ dàng join lấy lên Hóa đơn xuất) |
| unit_price_before_discount | decimal | | |
| un_resonable_cost | bool? | | Chi phí không hợp lý |

**Mô tả thông tin sa_invoice**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_object_address | String | | Địa chỉ |
| account_object_bank_account | String | | Tài khoản của khách hàng |
| account_object_bank_name | String | | Tên ngân hàng |
| account_object_code | String | | Mã khách hàng |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên khách hàng |
| account_object_tax_code | String | | Mã số thuế khách hàng |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| buyer | String | | Người mua hàng |
| currency_id | String | | Loại tiền |
| discount_rate_voucher | Decimal | | Tỷ lệ chiết khấu theo mặt hàng |
| discount_type | Int | | Loại chiết khấu: 0: Không chiết khấu 1: Theo mặt hàng 2: Theo % hóa đơn 3: Số tiền trên tổng số hóa đơn |
| employee_code | String | | Mã nhân viên bán hàng |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên |
| exchange_rate | Decimal | | Tỷ giá hối đoái |
| inv_date | Datetime | x | Ngày hóa đơn |
| inv_no | String | x | Số hóa đơn (bắt buộc nếu đơn vị xuất hoá đơn trước) |
| inv_series | String | x | Ký hiệu hóa đơn (bắt buộc nếu đơn vị xuất hoá đơn trước) |
| inv_template_no | String | x | Mẫu số hd (bắt buộc nếu đơn vị xuất hoá đơn trước) |
| inv_type_id | Int | x | Loại hóa đơn: 0: Nhập tay 1.Hóa đơn giá trị gia tăng; 2.Hóa đơn bán hàng; 3.Phiếu xuất kho kiêm vận chuyển hàng hóa nội bộ; 4.Phiếu xuất kho gửi bán hàng đại lý; 5.Hóa đơn xuất khẩu; 6.Hóa đơn bán hàng (dành cho tổ chức, cá nhân trong khu phi thuế quan) |
| is_paid | Bool | | Đã thanh toán dủ |
| is_posted | Bool | | Đã hạch toán |
| is_posted_last_year | Bool | | Đã hạch toán năm trước |
| payment_method | String | | Hình thức thanh toán |
| reftype | Int | x | Loại chứng từ 3564: Hóa đơn trả lại hàng mua |
| reftype_name | String | | Tên loại chứng từ |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "detail": [
            {
              "unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "sort_order": 1,
              "inventory_resale_type_id": 0,
              "quantity": 1,
              "unit_price": 20000,
              "amount_oc": 20000,
              "amount": 20000,
              "vat_rate": -3,
              "other_vat_rate": 4,
              "vat_amount_oc": 800,
              "vat_amount": 800,
              "discount_rate": 0,
              "discount_amount_oc": 0,
              "discount_amount": 0,
              "description": "nxson_diễn giải khi mua",
              "debit_account": "1111",
              "credit_account": "151",
              "vat_account": "1331",
              "exchange_rate_operator": "*",
              "vat_description": "Thuế GTGT - nxson_diễn giải khi mua",
              "inventory_item_id": "5ca6dbf1-218a-4172-b6ff-f6e6ac2d13c1",
              "inventory_item_code": "nxson_hh001",
              "inventory_item_name": "nxson_tên hàng hóa",
              "unit_name": "Bao",
              "stock_id": "f86fded4-de72-4d97-bee5-057eea6feae2",
              "stock_code": "nxson_makho",
              "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8",
              "purchase_purpose_code": "1",
              "purchase_purpose_name": "Hàng hoá, dịch vụ dùng riêng cho SXKD chịu thuế GTGT và sử dụng cho các hoạt động cung cấp hàng hoá, dịch vụ không kê khai, nộp thuế GTGT đủ điều kiện khấu thuế",
              "inventory_item_type": 0
            }
          ],
          "sa_invoice": {
            "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
            "discount_type": 0,
            "discount_rate_voucher": 0,
            "inv_date": "{{currentDate}}",
            "is_paid": false,
            "is_posted": true,
            "include_invoice": 1,
            "exchange_rate": 1,
            "account_object_id": "2c95ae98-a5eb-4b84-a940-33eddd3a8d68",
            "account_object_name": "nxson nhà cc01",
            "account_object_code": "nxson_ncc01",
            "account_object_address": "địa chỉ hóa đơn",
            "account_object_tax_code": "0101243150-198",
            "employee_id": "2c704672-e532-4386-8570-d1b78dfe2db9",
            "employee_name": "Nguyễn Xuân Sơn",
            "employee_code": "NV000007",
            "account_object_bank_account": "123456",
            "payment_method": "Tiền mặt",
            "currency_id": "VND",
            "refno_finance": "XK00003",
            "account_object_bank_name": "acb",
            "invoice_type": 0,
            "reftype": 3564
          },
          "voucher_type": 16,
          "org_refid": "16866308-d132-496c-8dcd-b48c8caa8782",
          "org_refno": "TLHM00010",
          "org_reftype": 3031,
          "org_reftype_name": "Trả lại hàng mua",
          "refdate": "{{currentDate}}",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "posted_date": "{{currentDate}}",
          "ca_refdate": "{{currentDate}}",
          "ca_posted_date": "{{currentDate}}",
          "ca_refno_finance": "PT000010",
          "ca_document_included": "3",
          "ca_journal_memo": "Thu tiền trả lại hàng mua của nxson nhà cc01 - lý do nộp",
          "in_reforder": "{{currentDate}}",
          "in_outward_refno": "XK00002",
          "is_invoice_exported": false,
          "is_posted_finance": true,
          "total_amount_oc": 20000,
          "total_amount": 20000,
          "refno_finance": "XK00002",
          "account_object_id": "2c95ae98-a5eb-4b84-a940-33eddd3a8d68",
          "account_object_name": "nxson nhà cc01",
          "account_object_tax_code": "0101243150-198",
          "account_object_code": "nxson_ncc01",
          "receiver": "người nhận phiếu xuất",
          "exchange_rate": 1,
          "currency_id": "VND",
          "receiver_address": "địa chỉ người nhận phiếu xuất",
          "journal_memo": "Trả lại hàng mua của nxson nhà cc01 - lý do xuất px",
          "out_document_included": "2",
          "payer": "người nộp - phiếu thu",
          "payer_address": "địa chỉ người nộp - phiếu thu",
          "employee_id": "2c704672-e532-4386-8570-d1b78dfe2db9",
          "employee_name": "Nguyễn Xuân Sơn",
          "employee_code": "NV000007",
          "caba_refno": "PT00003",
          "inv_date": "{{currentDate}}",
          "reftype": 3031,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn"
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Giảm giá hàng mua — Đẩy yêu cầu sinh chứng từ Giảm giá hàng mua

`POST /amiskt/v1/save`  (item=postamisktv1save8)

API đẩy yêu cầu sinh chứng từ Giảm giá hàng mua (voucher_type = 14) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Giảm giá hàng mua.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Giảm giá hàng mua). Chi tiết Xem cấu trúc voucher - Giảm giá hàng mua _vd: Xem cấu trúc voucher - Giảm giá hàng mua_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Giảm giá hàng mua (pu_discount)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 14 |
| org_refid | String | x | ID của chứng từ dữ liệu gốc |
| org_reftype | Int? | | Loại chứng từ gốc 3040: Hàng mua giảm giá - Giảm trừ công nợ 3041: Hàng mua giảm giá - Tiền mặt 3042: Hàng mua giảm giá - Giảm trừ công nợ - qua kho 3043: Hàng mua giảm giá - Tiền mặt - qua kho |
| org_refno | String | x | Số chứng từ trên dữ liệu gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| reftype | Int? | x | Loại chứng từ 3040: Hàng mua giảm giá - Giảm trừ công nợ 3041: Hàng mua giảm giá - Tiền mặt 3042: Hàng mua giảm giá - Giảm trừ công nợ - qua kho 3043: Hàng mua giảm giá - Tiền mặt - qua kho |
| reftype_name | String | | Tên loại chứng từ |
| refno_finance | String | | Số chứng từ Sổ tài chính |
| posted_date | DateTime? | x | Ngày hạch toán |
| refdate | DateTime? | x | Ngày chứng từ |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| in_reforder | DateTime? | | Ngày hạch toán |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã đối tượng |
| account_object_tax_code | String | | Mã số thuế |
| account_object_name | String | | Tên đối tượng |
| exchange_rate | Decimal | | Tỷ giá Mặc định là 1 |
| employee_id | Guid? | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Mã nhân viên |
| is_value_decrement_from_stock | Bool? | | Giảm giá trị hàng nhập kho |
| payer | String | | Người nộp |
| payer_address | String | | Địa chỉ người nộp |
| journal_memo | String | | Diễn giải |
| currency_id | String | x | Loại tiền tệ. Mặc định là VND |
| is_posted_finance | Bool? | | Trạng thái |
| total_sale_amount_oc | Decimal | x | Tổng tiền hàng nguyên tệ |
| total_sale_amount | Decimal | x | Tổng tiền hàng quy đổi |
| total_amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ |
| total_amount | Decimal | x | Tổng tiền thanh toán quy đổi |
| total_discount_amount_oc | Decimal | x | Chiết khấu nguyên tệ |
| total_discount_amount | Decimal | x | Chiết khấu quy đổi |
| total_vat_amount_oc | Decimal | x | Thuế GTGT nguyên tệ |
| total_vat_amount | Decimal | x | Thuế GTGT quy đổi |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Dòng hàng chi tiếtXem mô tả pu_discount_detail |

**Thông tin khác - pu_discount**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| caba_amount | decimal | | |
| caba_amount_oc | decimal | | |
| cash_book_posted_date | DateTime? | | Ngày ghi sổ thủ quỹ |
| created_by | string | | |
| created_date | DateTime? | | |
| currency_id | string | | Loại tiền |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| document_included | string | | Kèm theo |
| einvoice_import_type | int? | | Nhập khẩu hóa đơn điện tử của hãng nào |
| einvoice_item_name | string | | |
| einvoice_transaction_id | string | | Mã tra cứu HDDT |
| employee_id | Guid? | | Nhân viên mua hàng |
| employee_name | string | | Mã nhân viên |
| exchange_rate | decimal | | Tỉ giá hối đoái |
| in_reforder | DateTime? | | |
| is_posted_cash_book_finance | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ tài chính) |
| is_posted_cash_book_management | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ quản trị) |
| is_posted_finance | bool? | | Trạng thái ghi sổ Sổ tài chính |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| is_value_decrement_from_stock | bool? | | Giảm giá trị hàng nhập kho |
| journal_memo | string | | Diễn giải/Lý do nộp |
| modified_by | string | | |
| modified_date | DateTime? | | |
| payer | string | | Người nộp |
| payer_address | string | | Địa chỉ người nộp |
| posted_date | DateTime? | | Ngày hạch toán |
| pu_invoice_refid | Guid? | | ID của hóa đơn nhận |
| refdate | DateTime? | | Ngày chứng từ |
| refid | Guid? | | PK |
| refno_finance | string | | Số chứng từ sổ tài chính |
| refno_management | string | | Số chứng từ sổ quản trị |
| reforder | long? | | Số thứ tự nhập chứng từ |
| reftype | int? | | Loại chứng từ |
| reftype_name | string | | Tên loại chứng từ |
| total_amount | decimal | | Tổng tiền quy đổi |
| total_amount_oc | decimal | | Tổng tiền |
| total_vat_amount | decimal | | Tổng tiền thuế quy đổi |
| total_vat_amount_oc | decimal | | Tiền thuế NT |

**Mô tả thông tin pu_discount_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| amount | Decimal | x | Thành tiền quy đổi |
| amount_oc | Decimal | x | Thành tiền |
| bank_account_id | Guid? | | ID tài khoản ngân hàng |
| bank_account_number | String | | Số tài khoản ngân hàng |
| bank_name | String | | Tên chi nhánh ngân hàng |
| credit_account | String | x | TK Có |
| debit_account | String | x | TK Nợ |
| description | String | x | Tên hàng |
| discount_amount | Decimal | | Tiền chiết khấu quy đổi |
| discount_amount_oc | Decimal | | Tiền chiết khấu |
| discount_rate | Decimal | | Tỷ lệ chiết khấu |
| exchange_rate_operator | String | x | Toán tử quy đổi *=nhân; / =chia (mặc định k truyền là nhân) |
| is_description | Bool? | | Là dòng diễn giải |
| inventory_item_code | String | x | ID vật tư/hàng hóa |
| inventory_item_id | Guid? | x | ID hàng hóa/ Vật tư (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_name | String | x | Tên hàng trên danh mục |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| inventory_resale_type_id | Int? | x | Hàng hóa ký gửi, bán hộ 1: Hàng hóa giữ hộ, gia công 2: Hàng hóa bán hộ, ký gửii |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính |
| main_unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị tính chính |
| main_unit_price | Decimal | x | Đơn giá theo đơn vị chính (Sổ tài chính) |
| purchase_purpose_id | String | x | Mã nhóm hàng hóa dịch vụ Cần truyền purchase_purpose_id tương ứng của mỗi loại để tự động mapping trên hệ thống Amis Kế toán { "purchase_purpose_code": "1", "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8", "purchase_purpose_name": "Hàng hoá, dịch vụ dùng riêng cho SXKD chịu thuế GTGT và sử dụng cho các hoạt động cung cấp hàng hoá, dịch vụ không kê khai, nộp thuế GTGT đủ điều kiện khấu thuế" }, { "purchase_purpose_code": "2", "purchase_purpose_id": "d1609311-93aa-41c3-9d24-020bb6d47af5", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng chung cho SXKD chịu thuế và không chịu thuế đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "3", "purchase_purpose_id": "dcf4c47b-dd5b-4e2b-a524-4dbf6f815339", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng cho dự án đầu tư đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "4", "purchase_purpose_id": "1145d797-1304-446a-8fe9-d8b94f4568e2", "purchase_purpose_name": "Hàng hóa, dịch vụ không đủ điều kiện khấu trừ" }, { "purchase_purpose_code": "5", "purchase_purpose_id": "c1c27910-be49-470e-a9de-f32321b9d12e", "purchase_purpose_name": "Hàng hóa, dịch vụ không phải tổng hợp trên tờ khai 01\/ GTGT" } |
| quantity | Decimal | x | Số lượng |
| sort_order | Int? | x | Thứ tự sắp xếp các dòng chi tiết |
| stock_code | String | x | ID kho |
| stock_id | Guid? | x | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price | Decimal | x | Đơn giá |
| vat_account | String | | Tài khoản thuế |
| vat_amount | Decimal | | Tiền thuế quy đổi |
| vat_amount_oc | Decimal | | Tiền thuế |
| vat_description | String | | Diễn giải thuế |
| vat_rate | Decimal | | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |
| lot_no | String | | Số lô |
| expiry_date | DateTime? | | Hạn dùng |
| | String | | ID công trình - có thể chỉ cần dùng project_work_code để mapping với danh mục |
| | String | | Mã công trình |
| | String | | Tên công trình |
| | | | |
| branch_id | Guid? | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| account_object_id | Guid? | x | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| employee_id | Guid? | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| reftype | Int? | x | Loại chứng từ 3402: Hóa đơn giảm giá hàng mua |
| refdate | Datetime? | x | Ngày chứng từ (Chi tiền mặt/ Chứng từ ghi nợ) |
| posted_date | Datetime? | x | Ngày hạch toán (Chi tiền mặt/ Chứng từ ghi nợ) |
| inv_date | Datetime? | x | Ngày hóa đơn |
| account_object_name | String | x | Tên nhà cung cấp/ khách hàng/ cán bộ |
| account_object_address | String | | Địa chỉ người nhận |
| include_invoice | Int? | | Có đính kèm hóa đơn không? 0: Không kèm hóa đơn; 1: Nhận kèm hóa đơn; 2: Không có hóa đơn |
| inv_template_no | String | | Mẫu số hóa đơn |
| inv_series | String | | Ký hiệu hóa đơn |
| inv_no | String | | Số hóa đơn |
| account_object_code | String | | Mã nhà cung cấp |
| refno_finance | String | x | Số chứng từ |
| exchange_rate | Decimal | x | Tỷ giá (mặc định là 1) |

**Thông tin khác - pu_discount_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| confronting_ref_detail_id | Guid? | | |
| confronting_refid | Guid? | | |
| confronting_refno_finance | string | | Số chứng từ đối trừ |
| confronting_refno_management | string | | Số chứng từ đối trừ |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| expense_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| job_code | string | | Mã ĐT tập hợp chi phí |
| job_id | Guid? | | Đối tượng THCP - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| order_code | string | | Mã đơn hàng (bán hàng) |
| order_id | Guid? | | Id Đơn hàng |
| organization_unit_code | string | | Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị sử dụng (Phòng ban trong cơ cấu tổ chức) - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| project_work_code | string | | Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/Dự án - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| pu_contract_code | string | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | PK hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_ref_detail_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trích yếu hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_invoice_refid | Guid? | | ID của hóa đơn nhận (lấy dữ liệu cho dễ dàng khi ghi sổ TaxLedger) - Thông tin chưa hỗ trợ kết nối |
| pu_order_ref_detail_id | Guid? | | ID chi tiết đơn mua hàng |
| pu_order_refid | Guid? | | Số đơn mua hàng |
| pu_voucher_inv_date | DateTime? | | |
| pu_voucher_inv_no | string | | |
| pu_voucher_inv_series | string | | |
| pu_voucher_inv_template_no | string | | |
| pu_voucher_ref_detail_id | Guid? | | ID chi tiết chứng từ mua hàng |
| pu_voucher_refid | Guid? | | ID của chứng từ mua hàng |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "detail": [
            {
              "stock_id": "f86fded4-de72-4d97-bee5-057eea6feae2",
              "inventory_item_id": "5ca6dbf1-218a-4172-b6ff-f6e6ac2d13c1",
              "unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "refdate": "{{currentDate}}",
              "sort_order": 1,
              "quantity": 1,
              "unit_price": 20000,
              "amount_oc": 20000,
              "amount": 20000,
              "vat_rate": -3,
              "vat_amount_oc": 800,
              "vat_amount": 800,
              "description": "nxson_diễn giải khi mua",
              "debit_account": "1111",
              "credit_account": "151",
              "vat_account": "1331",
              "vat_description": "Thuế GTGT - nxson_diễn giải khi mua",
              "inventory_item_code": "nxson_hh001",
              "stock_code": "nxson_makho",
              "unit_name": "Bao",
              "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8",
              "purchase_purpose_code": "1",
              "inventory_item_type": 0,
              "is_description": false,
              "inventory_item_name": "nxson_tên hàng hóa",
              "other_vat_rate": 4
            }
          ],
          "pu_invoice": {
            "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
            "refdate": "{{currentDate}}",
            "inv_date": "{{currentDate}}",
            "account_object_id": "2c95ae98-a5eb-4b84-a940-33eddd3a8d68",
            "account_object_name": "nxson nhà cc01",
            "account_object_code": "nxson_ncc01",
            "account_object_address": "địa chỉ hóa đơn",
            "account_object_tax_code": "0101243150-198",
            "inv_link_code": "matracuu",
            "inv_link": "duongdan",
            "inv_template_no": "01GTKT0/001",
            "inv_series": "AH/24T",
            "inv_no": "00000002",
            "reftype": 3402
          },
          "voucher_type": 14,
          "org_refid": "149f138c-e5e3-41cc-8b22-9ddbf38cea6d",
          "org_refno": "GGHM00001",
          "org_reftype": 3040,
          "org_reftype_name": "giảm giá hàng mua 1",
          "refdate": "{{currentDate}}",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "account_object_id": "2c95ae98-a5eb-4b84-a940-33eddd3a8d68",
          "employee_id": "2c704672-e532-4386-8570-d1b78dfe2db9",
          "posted_date": "{{currentDate}}",
          "in_reforder": "{{currentDate}}",
          "is_value_decrement_from_stock": true,
          "exchange_rate": 1,
          "refno_finance": "PT00004",
          "account_object_name": "nxson nhà cc01",
          "account_object_code": "nxson_ncc01",
          "employee_name": "Nguyễn Xuân Sơn",
          "payer": "người nộp",
          "payer_address": "địa chỉ phiếu thu",
          "journal_memo": "lý do nộp",
          "document_included": "2",
          "currency_id": "VND",
          "reftype": 3041,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn"
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Đơn đặt hàng — Đẩy yêu cầu sinh chứng từ Đơn đặt hàng

`POST /amiskt/v1/save`  (item=postamisktv1save11)

API đẩy yêu cầu sinh chứng từ Đơn đặt hàng (voucher_type = 20) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Đơn đặt hàng.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Đơn đặt hàng). Chi tiết Xem cấu trúc voucher - Đơn đặt hàng. _vd: Xem cấu trúc voucher - Đơn đặt hàng_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Đơn đặt hàng (sa_order)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 20 |
| org_refid | Guid | x | ID chứng từ (trường bắt buộc) |
| org_refno | String | | Số chứng từ |
| org_reftype | Int | | Loại chứng từ gốc |
| org_refcode | String | | Mã chứng từ |
| org_reftype_name | String | | Tên loại chứng từ |
| account_object_id | Guid | x | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | x | Mã khách hàng |
| account_object_name | String | x | Tên khách hàng là tổ chức hoặc cá nhân |
| account_object_address | String | | Địa chỉ |
| account_object_tax_code | String | | Mã số thuế |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| currency_id | String | | Loại tiền |
| exchange_rate | Decimal | | Tỷ giá hối đoái |
| delivered_status | Int | | Tình trạng giao hàng 0: Chưa giao 1: Đang giao 2: Đã giao đủ (Default = 0) |
| delivery_date | DateTime | | Ngày giao hàng |
| discount_rate_voucher | Decimal | | Tỷ lệ/ Tiền chiết khấu theo mặt hàng/ tổng chứng từ (Default = 0) |
| discount_type | Int | | Loại chiết khấu 0: Không chiết khấu 1: Theo mặt hàng 2: Theo % hóa đơn 3: Số tiền trên tổng hóa đơn (Default = 0) |
| due_day | Int | | Số ngày được nợ |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_code | String | | Mã nhân viên |
| employee_name | String | | Tên nhân viên |
| is_calculated_cost | Bool | | Check tính giá thành (Default = false) |
| is_invoiced | Bool | | Trạng thái đã xuất hóa đơn |
| journal_memo | String | | Ghi chú |
| receiver | String | | Người nhận hàng |
| refdate | DateTime | x | Ngày đơn hàng |
| refno | String | | Số đơn hàng |
| reftype | Int | x | Loại chứng từ 3520: Đơn đặt hàng |
| revenue_status | Int | | Tình trạng ghi nhận doanh số 0: chưa ghi doanh số 1 đã ghi doanh số (Default = 0) |
| shipping_address | String | | Địa chỉ giao hàng |
| other_term | String | | Điều khoản khác |
| created_date | DateTime | | Ngày tạo |
| created_by | String | | người tạo |
| modified_date | DateTime | | Ngày sửa |
| modified_by | String | | Người sửa |
| status | Int | x | Tình trạng đơn hàng 0: Chưa thực hiện 1: Đang thực hiện 2: Hoàn thành 3: Đã hủy bỏ (Default = 0) |
| detail | List | x | Xem mô tả sa_order_detail |

**Thông tin khác - sa_order**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| attachment_id_list | string | | Lưu list id tệp đính kèm |
| crm_id | string | | ID đơn hàng bên CRM |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| last_year_invoice_amount | decimal | | Giá trị đã xuất hóa đơn năm trước |
| last_year_invoice_amount_oc | decimal | | Giá trị đã xuất hóa đơn năm trước nguyên tệ |
| payment_term_code | string | | |
| payment_term_id | Guid? | | Mã điều kiện chiết khấu |
| payment_term_name | string | | |
| quote_refid | Guid? | | FK với bảng báo giá |
| total_amount | decimal | | Tổng tiền thanh toán quy đổi |
| total_amount_made | decimal | | Tổng tiền đã thực hiện quy đổi |
| total_amount_made_oc | decimal | | Tổng số tiền đã thực hiện nguyên tệ |
| total_amount_oc | decimal | | Tổng tiền thanh toán |
| total_discount_amount | decimal | | Tổng tiền chiết khấu quy đổi |
| total_discount_amount_oc | decimal | | Tổng tiền chiết khấu |
| total_invoice_amount | decimal | | Giá trị đã xuất hóa đơn quy đổi |
| total_invoice_amount_oc | decimal | | Giá trị đã xuất hóa đơn nguyên tệ |
| total_receipted_amount | decimal | | Thực thu quy đổi (hiển thị trên danh sách) |
| total_receipted_amount_oc | decimal | | Thực thu nguyên tệ (hiển thị trên danh sách) |
| total_sale_amount | decimal | | Tổng tiền hàng quy đổi |
| total_sale_amount_oc | decimal | | Tổng tiền hàng |
| total_vat_amount | decimal | | Tổng tiền thuế quy đổi |
| total_vat_amount_oc | decimal | | Tổng tiền thuế |

**Mô tả thông tin sa_order_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| amount | Decimal | x | Tổng tiền thanh toán quy đổi (Default = 0) |
| amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ (Default = 0). |
| description | String | x | Tên hàng |
| discount_amount | Decimal | x | Tổng tiền chiết khấu quy đổi (Default = 0) |
| discount_amount_oc | Decimal | x | Tổng tiền chiết khấu nguyên tệ (Default = 0) |
| discount_rate | Decimal | x | Tỷ lệ/ Tiền chiết khấu (Default = 0) |
| exchange_rate_operator | String | x | Toán tử quy đổi |
| expiry_date | DateTime | | Ngày hết hạn |
| guaranty_period | String | | Thời hạn bảo hành |
| is_description | Bool | | Là diễn giải |
| inventory_item_code | String | x | Mã hàng |
| inventory_item_id | Guid | x | ID hàng hóa/ Vật tư (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| inventory_item_name | String | x | Tên hàng |
| is_promotion | Bool | | Là hàng khuyến mãi (Default = false) |
| lot_no | String | | Số lô |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính (Default = 1) |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính (Default = 0) |
| main_unit_id | Guid | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị tính chính |
| main_unit_price | Decimal | x | Đơn giá theo đơn vị chính tính (Default = 0) |
| quantity | Decimal | x | Số lượng (Default = 0) |
| quantity_delivered_in | Decimal | | Số đã giao (tính theo bán hàng) (Default = 0) |
| quantity_delivered_in_last_year | Decimal | | Số đã giao năm trước (tính theo bán hàng) (Default = 0) |
| quantity_delivered_sa | Decimal | | Số đã giao (tính theo phiếu xuất) (Default = 0) |
| quantity_delivered_sa_last_year | Decimal | | Số đã giao năm trước (tính theo phiếu xuất) (Default = 0) |
| sort_order | Int | x | Thứ tự sắp xếp (Default = 1) |
| specificity | String | | |
| stock_code | String | | Mã kho hàng |
| stock_id | Guid | | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| stock_name | String | | Tên kho hàng |
| unit_id | Guid | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price | Decimal | x | Đơn giá theo đơn vị tính (Default = 0) |
| unit_price_after_tax | Decimal | | Đơn giá theo đơn vị tính sau thuế (Default = 0) |
| vat_amount | Decimal | x | Tồng tiền thuế quy đổi (Default = 0) |
| vat_amount_oc | Decimal | x | Tổng tiền thuế nguyên tệ (Default = 0) |
| vat_rate | Decimal | x | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |

**Thông tin khác - sa_order_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| crm_id | string | | ID detail đơn hàng bên CRM |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| expense_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| job_code | string | | Mã ĐT tập hợp chi phí |
| job_id | Guid? | | Đối tượng tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| last_year_delivered_amount | decimal | | |
| last_year_delivered_amount_oc | decimal | | |
| last_year_delivered_before_tax_amount | decimal | | |
| last_year_delivered_before_tax_amount_oc | decimal | | |
| list_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| main_quantity_delivered_in | decimal | | |
| main_quantity_delivered_in_last_year | decimal | | |
| main_quantity_delivered_sa | decimal | | |
| main_quantity_delivered_sa_last_year | decimal | | |
| organization_unit_code | string | | Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| panel_height_quantity | decimal | | |
| panel_length_quantity | decimal | | |
| panel_quantity | decimal | | |
| panel_radius_quantity | decimal | | |
| panel_width_quantity | decimal | | |
| project_work_code | string | | Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| quantity_delivered_in | decimal | | |
| quantity_delivered_in_last_year | decimal | | Số đã giao năm trước (tính theo Bán hàng) |
| quantity_delivered_sa | decimal | | |
| quantity_delivered_sa_last_year | decimal | | Số đã giao năm trước (tính theo Phiếu xuất) |
| ref_detail_id | Guid? | | |
| refid | Guid? | | |
| sa_quote_ref_detail_id | Guid? | | |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "voucher_type": 20,
          "org_refid": "{{$guid}}",
          "org_refcode": "20D6C806-B3DD-4308-BEAF-54AA1C8F1D01",
          "org_refno": "CTG0002",
          "org_reftype": 1510,
          "org_reftype_name": "Loại CAReceipt",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "refdate": "{{currentDate}}",
          "employee_id": "2c704672-e532-4386-8570-d1b78dfe2db9",
          "payment_term_id": "993c9f72-6b2a-49e8-9368-c0ae703f25a9",
          "payment_term_code": "nxson-DKTT",
          "payment_term_name": "nxson - tên điều khoản thanh toán",
          "due_day": 10,
          "delivery_date": "{{currentDate}}",
          "is_calculated_cost": true,
          "currency_id": "VND",
          "exchange_rate": 1,
          "refno": "ĐH00001",
          "account_object_id": "6265f8bd-677b-4411-ab63-cd04f7dd224d",
          "account_object_name": "Nguyễn Xuân Sơn test 01",
          "account_object_address": "ngoại giao đoàn 01",
          "account_object_code": "nxson_kh01",
          "account_object_tax_code": "0101243150-198",
          "receiver": "Nguyễn Xuân Anh",
          "journal_memo": "diễn giải",
          "shipping_address": "địa chỉ giao hàng",
          "other_term": "điều khoản khác",
          "employee_code": "NV000007",
          "employee_name": "Nguyễn Xuân Sơn",
          "discount_type": 0,
          "discount_rate_voucher": 0,
          "is_invoiced": false,
          "reftype": 3520,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn",
          "detail": [
            {
              "business_type": 1,
              "sort_order": 1,
              "amount_oc": 23000,
              "amount": 23000,
              "vat_amount": 0,
              "vat_amount_oc": 0,
              "vat_rate": 0,
              "discount_rate": 0,
              "discount_amount_oc": 0,
              "discount_amount": 0,
              "description": "Chi tiền cho Nguyễn Xuân Sơn test 01 - diễn giải",
              "debit_account": "1112",
              "credit_account": "1111",
              "account_object_id": "6265f8bd-677b-4411-ab63-cd04f7dd224d",
              "account_object_code": "ma_doi_tuong",
              "account_object_name": "tên đối tượng"
            },
            {
              "sort_order": 2,
              "is_promotion": false,
              "quantity": 1,
              "unit_price": 14000,
              "amount_oc": 14000,
              "amount": 14000,
              "discount_rate": 3,
              "discount_amount_oc": 420,
              "discount_amount": 420,
              "vat_rate": -3,
              "vat_amount_oc": 1086,
              "vat_amount": 1086,
              "other_vat_rate": 8,
              "description": "nxson_diễn giải khi bán",
              "unit_name": "Bao",
              "is_description": false
            }
          ]
        }
      ]
    }
```

### Chứng từ › Chứng từ bán hàng — Đẩy yêu cầu sinh chứng từ Chứng từ bán hàng

`POST /amiskt/v1/save`  (item=postamisktv1save15)

API đẩy yêu cầu sinh chứng từ Chứng từ bán hàng (voucher_type = 13) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Chứng từ bán hàng


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Chứng từ bán hàng). Chi tiết Xem cấu trúc voucher - Chứng từ bán hàng. _vd: Xem cấu trúc voucher - Chứng từ bán hàng_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Chứng từ bán hàng (sa_voucher)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 13 |
| org_refid | Guid | x | ID của chứng từ dữ liệu gốc (tự định nghĩa, lưu lại) |
| org_refno | String | x | Số chứng từ gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã khách hàng (lấy ở API get_dictionary với data_type = 1) |
| account_object_name | String | | Tên khách hàng (lấy ở API get_dictionary với data_type = 1) |
| account_object_tax_code | String | | Mã số thuế (lấy ở API get_dictionary với data_type = 1) |
| account_object_address | String | | Địa chỉ (lấy ở API get_dictionary với data_type = 1) |
| currency_id | String | | Mã đồng tiền thanh toán (VND, USD, ...) |
| exchange_rate | Decimal | | Tỉ giá hối đoái (Mặc định = 1) |
| discount_rate_voucher | Decimal | | Tỷ lệ chiết khấu theo mặt hàng |
| discount_type | Int | | Loại chiết khấu: 0: Không chiết khấu 1: Theo mặt hàng 2: Theo % hóa đơn 3: Theo số tiền trên tổng hóa đơn |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_code | String | | Mã NV bán hàng (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) |
| employee_name | String | | Mã nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) |
| include_invoice | Int | | Có đính kèm hóa đơn không? 0: Không kèm hóa đơn; 1: Nhận kèm hóa đơn; 2: Không có hóa đơn |
| in_reforder | Datetime | | Giờ nhập xuất |
| inv_date | Datetime | | Ngày hóa đơn (sử dụng khi là chứng từ bán hàng kèm hóa đơn) |
| inv_no | String | | Số hóa đơn (sử dụng khi là chứng từ bán hàng kèm hóa đơn) |
| inv_series | String | | Ký hiệu hóa đơn (sử dụng khi là chứng từ bán hàng kèm hóa đơn) |
| inv_template_no | String | | Mẫu số hóa đơn (sử dụng khi là chứng từ bán hàng kèm hóa đơn) |
| is_invoice_exported | Bool | | Đã xuất hóa đơn |
| is_posted_finance | Bool | | Đánh dấu ghi sổ quản trị |
| inv_type_id | Int | | Loại hóa đơn: 0: Nhập tay 1.Hóa đơn giá trị gia tăng; 2.Hóa đơn bán hàng; 3.Phiếu xuất kho kiêm vận chuyển hàng hóa nội bộ; 4.Phiếu xuất kho gửi bán hàng đại lý; 5.Hóa đơn xuất khẩu; 6.Hóa đơn bán hàng (dành cho tổ chức, cá nhân trong khu phi thuế quan) |
| is_sale_with_outward | Bool | x | Bán hàng kiêm phiếu xuất kho |
| journal_memo | String | | Lý do nộp/ Diễn giải |
| outward_exported_status | Int | | Đã xuất hàng 0: Chưa xuất 1: Đã xuất 3: Xuất một phần |
| payer | String | | Người nộp (Bán hàng thu tiền ngay) / Người liên hệ (Bán hàng chưa thu tiền) |
| posted_date | Datetime | x | Ngày hạch toán |
| due_date | Datetime | | Hạn thanh toán |
| due_day | string | | Số ngày được nợ |
| refdate | Datetime | x | Ngày chứng từ |
| refno_finance | Long | | Số chứng từ bán hàng |
| reftype | Int | x | Loại chứng từ 3530: Bán hàng hóa, dịch vụ trong nước chưa thu tiền 3531: Bán hàng hóa, dịch vụ trong nước - Tiền mặt 3532: Bán hàng xuất khẩu 3534: Bán hàng đại lý bán đúng giá - Chưa thu tiền 3535: Bán hàng đại lý bán đúng giá - Tiền mặt 3536: Bán hàng nhận ủy thác xuất khẩu 3537: Bán hàng hóa, dịch vụ trong nước - Chuyển khoản 3538: Bán hàng đại lý bán đúng giá - Chuyển khoản 3570: Bán dịch vụ trong nước chưa thu tiền 3571: Bán dịch vụ trong nước - Tiền mặt 3572: Bán dịch vụ trong nước - Chuyển khoản |
| reftype_name | String | | Tên loại chứng từ |
| shipping_address | String | | Địa điểm giao hàng |
| supplier_name | String | | Tên nhà cung cấp/ đơn vị ủy thác xuất khẩu |
| total_sale_amount_oc | Decimal | x | Tổng tiền hàng nguyên tệ |
| total_sale_amount | Decimal | x | Tổng tiền hàng quy đổi |
| total_amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ |
| total_amount | Decimal | x | Tổng tiền thanh toán quy đổi |
| total_discount_amount_oc | Decimal | x | Chiết khấu nguyên tệ |
| total_discount_amount | Decimal | x | Chiết khấu quy đổi |
| total_vat_amount_oc | Decimal | x | Thuế GTGT nguyên tệ |
| total_vat_amount | Decimal | x | Thuế GTGT quy đổi |
| custom_field1 | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| in_outward | in_outward | | Thông tin phiếu xuất kho (sử dụng khi là chứng từ bán hàng kiêm phiếu xuất) Bắt buộc khi is_sale_with_outward = true - Xem mô tả in_outward |
| sa_invoice | sa_invoice | | Thông tin hóa đơn (sử dụng khi là chứng từ bán hàng kèm hóa đơn) - Xem mô tả sa_invoice |
| detail | List | x | Xem mô tả sa_voucher_detail |

**Thông tin khác - sa_voucher**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| bank_account_id | Guid? | | |
| bank_account_number | string | | |
| bank_name | string | | |
| caba_amount | decimal | | |
| caba_amount_oc | decimal | | |
| cash_book_posted_date | DateTime? | | Ngày ghi sổ thủ quỹ |
| created_by | string | | |
| created_date | DateTime? | | |
| currency_id | string | | Loại tiền |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| employee_code | string | | |
| employee_name | string | | Mã nhân viên |
| in_reforder | DateTime? | | Giờ nhập xuất |
| inv_template_no | string | | Mẫu số hóa đơn (sử dụng khi là chứng từ bán hàng kèm hóa đơn) |
| is_invoice_exported_last_year | bool? | | Đã xuất hóa đơn năm trước |
| is_posted_cash_book_finance | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ tài chính) |
| is_posted_cash_book_management | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ quản trị) |
| is_remind_debt | bool? | | Tắt/bật tính năng nhắc nợ tự động |
| modified_by | string | | |
| modified_date | DateTime? | | |
| outward_exported_status | int? | | Đã xuất hàng 0: Chưa xuất 1: Đã xuất 3: Xuất một phần |
| paid_type | int? | | Trạng thái thanh toán: 0 = Chưa thanh toán; 1 = Thanh toán hết; 2 = Thanh toán một phần |
| payment_term_code | string | | |
| payment_term_name | string | | |
| pu_voucher_refid | Guid? | | |
| refno_management | string | | Số chứng từ sổ quản trị |
| reforder | long? | | Số thứ tự nhập chứng từ |
| sa_invoice_request_refid | Guid? | | |
| supplier_code | string | | Mã nhà cung cấp |
| publish_taxcode_status | int | | Trạng thái phát hành của CQT, tham khảo enum mục hóa đơn |
| publish_status | int | | Trạng thái phát hành hóa đơn, tham khảo enum mục hóa đơn |
| publish_taxcode | string | | Mã số thuế phát hành |
| transaction_id | string | | Mã cơ quan thuế |
| company_tax_code | string | | Mã số thuế |
| inv_link_code | string | | Mã tra cứu hóa đơn |
| inv_link | string | | Link tra cứu hóa đơn |

**Mô tả thông tin sa_voucher_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| account_object_address | String | | Địa chỉ |
| account_object_code | String | | Mã đối tượng |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên đối tượng |
| amount_after_tax | Decimal | | Thành tiền sau thuế |
| credit_account | String | x | TK có |
| exchange_rate_operator | String | x | Toán tử quy đổi *=nhân; / =chia (mặc định: nhân) => bắt buộc phải truyền. Nếu không truyền khi lên báo cáo “Sổ chi tiết vật tư hàng hóa” sẽ bị lỗi dữ liệu |
| inventory_item_id | Guid? | x | ID hàng hóa/ Vật tư (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_code | String | x | Mã vật tư/hàng hóa |
| inventory_item_name | String | x | Tên vật tư/hàng hóa |
| description | String | x | Diễn giải |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| stock_code | String | x | Mã kho |
| is_commercial_abatement | Bool | | Có là dòng hàng chiết khấu thương mại không? (Chỉ áp dùng với reftype bao gồm 3530, 3531, 3537) |
| stock_id | Guid? | x | ID kho - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 3) |
| stock_name | String | x | Tên kho |
| debit_account | String | x | TK nợ |
| sale_account | String | | Tài khoản doanh thu |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| main_unit_id | Guid? | x | ID đơn vị tính chính (lấy ở API get_dictionary với data_type = 4) |
| main_unit_price | Decimal | x | Đơn giá theo đơn vị tính chính |
| main_unit_name | String | x | Tên đơn vị tính chính |
| main_quantity | Decimal | x | Số lượng theo đơn vị tính chính |
| quantity | Decimal | x | Số lượng |
| unit_price | Decimal | x | Đơn giá |
| unit_price_after_tax | Decimal | | Đơn giá sau thuế |
| unit_price_after_discount | Decimal | | Đơn giá sau chiết khấu |
| amount_oc | Decimal | x | Thành tiền |
| amount | Decimal | x | Thành tiền quy đổi |
| discount_rate | Decimal | x | Tỷ lệ chiết khấu |
| discount_amount_oc | Decimal | x | Tiền chiết khấu |
| discount_amount | Decimal | x | Tiền chiết khấu quy đổi |
| discount_account | String | | TK chiết khấu |
| vat_description | String | | Diễn giải thuế |
| vat_rate | Decimal | | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |
| vat_amount_oc | Decimal | x | Tiền thuế (bắt buộc khi có vat_rate) |
| vat_amount | Decimal | x | Tiền thuế quy đổi (bắt buộc khi có vat_rate) |
| vat_account | String | | Tài khoản thuế |
| is_description | Bool? | | Là dòng diễn giải |
| is_promotion | Bool? | | Là hàng khuyến mãi |
| is_un_update_outward_price | Bool? | | Không cập nhật giá xuất kho |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị tính chính => bắt buộc phải truyền. Nếu không truyền khi lên báo cáo “Sổ chi tiết vật tư hàng hóa” sẽ bị lỗi dữ liệu |
| sort_order | Int? | x | Thứ tự |
| stock_account | String | | Tài khoản kho |
| un_resonable_cost | Bool? | | Khoản phí không rõ nguyên nhân |
| inventory_item_description | String | | Ghi chú sản phẩm |
| lot_no | String | | Số lô |
| expiry_date | DateTime? | | Hạn dùng |
| organization_unit_code | String | | Đơn vị (mã phòng ban/chi nhánh) (lấy ở API get_dictionary với data_type = 6) |

**Thông tin khác - sa_voucher_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| allocation_id | int | | Map dữ liệu bảng sa_voucher_detail với bảng sa_voucher_detail_allocation |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| confronting_ref_detail_id | Guid? | | Số chứng từ đối trừ chi tiết (cho PP đích danh) |
| confronting_refid | Guid? | | Số chứng từ đối trừ cho PP đích danh |
| confronting_refno_finance | string | | Số chứng từ đối trừ |
| confronting_refno_management | string | | Số chứng từ đối trừ |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_detail_id | Guid? | | Chi tiết dòng hàng trên Hợp đồng bán - không nhận qua API, chương trình tự gán khi ghép mã hàng |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| cost_account | string | | Tài khoản giá vốn |
| cost_amount_finance | decimal | | Tiền vốn theo sổ tài chính |
| cost_amount_management | decimal | | Tiền vốn theo sổ quản trị - Thông tin chưa hỗ trợ kết nối |
| cost_main_unit_price_finance | decimal | | Đơn giá vốn theo đơn vị tính chính sổ tài chính - Thông tin chưa hỗ trợ kết nối |
| cost_main_unit_price_management | decimal | | Đơn giá vốn (ĐVC) theo sổ quản trị - Thông tin chưa hỗ trợ kết nối |
| cost_unit_price_finance | decimal | | Đơn giá vốn sổ tài chính |
| cost_unit_price_management | decimal | | Đơn giá vốn theo sổ quản trị - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| expense_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| export_tax_account | string | | Tài khoản thuế xuất khẩu |
| export_tax_amount | decimal | | Tiền thuế xuất khẩu quy đổi |
| export_tax_rate | decimal | | % thuế xuất khẩu |
| fob_amount | decimal | | Giá FOB (giá tính thuế xuất khẩu) quy đổi |
| guaranty_period | string | | Thời hạn bảo hành |
| in_transfer_ref_detail_id | Guid? | | ID của dòng detail chứng từ chuyển kho |
| in_transfer_refid | Guid? | | ID của chứng từ chuyển kho |
| inventory_resale_type_id | int? | | Hàng hóa giữ hộ/bán hộ |
| job_code | string | | Mã đối tượng tập hợp chi phí |
| job_id | Guid? | | Đối tượng tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| not_in_vat_declaration | bool? | | HHDV không tổng hợp trên tờ khai GTGT |
| order_code | string | | Mã đơn hàng (bán hàng) |
| order_id | Guid? | | ID đơn hàng |
| organization_unit_id | Guid? | | Đơn vị - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên cơ cấu tổ chức - Thông tin chưa hỗ trợ kết nối |
| outward_ref_detail_id | Guid? | | ID chi tiết của chứng từ xuất kho bán hàng |
| outward_refid | Guid? | | ID của chứng từ xuất kho |
| panel_height_quantity | decimal | | Chiều cao |
| panel_length_quantity | decimal | | Chiều dài |
| panel_quantity | decimal | | Lượng, số tấm |
| panel_radius_quantity | decimal | | Bán kính |
| panel_width_quantity | decimal | | Chiều rộng |
| project_work_code | string | | Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Thông tin chưa hỗ trợ kết nối |
| pu_voucher_ref_detail_id | Guid? | | ID chi tiết của chứng từ mua hàng |
| pu_voucher_refid | Guid? | | ID của chứng từ mua hàng |
| sa_invoice_refid | Guid? | | ID của hóa đơn xuất (mục đích dễ dàng join lấy lên hóa đơn xuất) |
| sa_order_ref_detail_id | Guid? | | RefDetailID của đơn đặt hàng |
| sa_quote_ref_detail_id | Guid? | | ID của báo giá |
| specificity | string | | |
| ta_career_group_id | int? | | ID nhóm ngành nghề |

**Mô tả thông tin in_outward**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_object_address | String | | Địa chỉ/ bộ phận |
| account_object_code | String | | Mã đối tượng |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục. |
| account_object_name | String | | Tên đối tượng |
| account_object_tax_code | String | | Mã số thuế đối tượng |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| contact_name | String | | Tên người nhận/ bộ phận/ của |
| contract_code | String | | Hợp đồng số |
| employee_code | String | | Mã nhân viên |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên |
| in_reforder | Datetime | x | Giờ nhập xuất kho |
| inventory_posted_date | Datetime | | Ngày ghi sổ kho |
| journal_memo | String | | Lý do/ về việcis_invoice_machine |
| posted_date | Datetime | x | Ngày hoạch toán |
| refdate | Datetime | x | Ngày chứng từ |
| reforder | Long | | Số thứ tự nhập chứng từ |
| reftype | Int | x | Loại chứng từ 2020: Xuất kho bán hàng |
| reftype_name | String | | Tên loại chứng từ |
| refno_finance | Long | | Số chứng từ phiếu xuất kho |

**Mô tả thông tin sa_invoice**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_object_address | String | | Địa chỉ |
| account_object_bank_account | String | | Tài khoản của khách hàng |
| account_object_bank_name | String | | Tên ngân hàng |
| account_object_code | String | | Mã khách hàng |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên khách hàng |
| account_object_tax_code | String | | Mã số thuế khách hàng |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| buyer | String | | Người mua hàng |
| identification_number | String | | CCCD người mua |
| passport_number | String | | số hộ chiếu |
| budgetary_unit_code | string | | Mã số đơn vị có quan hệ với ngân sách |
| currency_id | String | | Loại tiền |
| phone_number | String | | Số điện thoại người mua |
| discount_rate_voucher | Decimal | | Tỷ lệ chiết khấu theo mặt hàng |
| discount_type | Int | | Loại chiết khấu: 0: Không chiết khấu 1: Theo mặt hàng 2: Theo % hóa đơn 3: Theo số tiền trên tổng hóa đơn |
| employee_code | String | | Mã nhân viên bán hàng |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên |
| exchange_rate | Decimal | | Tỷ giá hối đoái |
| inv_date | Datetime | x | Ngày hóa đơn |
| inv_no | String | x | Số hóa đơn (bắt buộc nếu đơn vị xuất hoá đơn trước) |
| inv_series | String | x | Ký hiệu hóa đơn (bắt buộc nếu đơn vị xuất hoá đơn trước) |
| inv_template_no | String | x | Mẫu số hd (bắt buộc nếu đơn vị xuất hoá đơn trước) |
| inv_type_id | Int | x | Loại hóa đơn: 1.Hóa đơn giá trị gia tăng; 2.Hóa đơn bán hàng; 3.Phiếu xuất kho kiêm vận chuyển hàng hóa nội bộ; 4.Phiếu xuất kho gửi bán hàng đại lý; 5.Hóa đơn xuất khẩu; 6.Hóa đơn bán hàng (dành cho tổ chức, cá nhân trong khu phi thuế quan) |
| is_paid | Bool | | Đã thanh toán dủ |
| is_posted | Bool | | Đã hạch toán |
| is_posted_last_year | Bool | | Đã hạch toán năm trước |
| is_invoice_machine | Bool | | Là hóa đơn từ máy tính tiền |
| payment_method | String | | Hình thức thanh toán |
| reftype | Int | x | Loại chứng từ 3560: Hóa đơn bán hàng hóa, dịch vụ trong nước |
| reftype_name | String | | Tên loại chứng từ |
| total_sale_amount_oc | Decimal | x | Tổng tiền hàng nguyên tệ |
| total_sale_amount | Decimal | x | Tổng tiền hàng quy đổi |
| total_amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ |
| total_amount | Decimal | x | Tổng tiền thanh toán quy đổi |
| total_discount_amount_oc | Decimal | x | Chiết khấu nguyên tệ |
| total_discount_amount | Decimal | x | Chiết khấu quy đổi |
| total_vat_amount_oc | Decimal | x | Thuế GTGT nguyên tệ |
| total_vat_amount | Decimal | x | Thuế GTGT quy đổi |
| custom_field1 | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |

**Body ví dụ**
```json
{
      "org_company_code": "CongTyG8",
      "voucher": [
        {
          "voucher_type": "13",
          "reftype": 3530,
          "org_refid": "4c5cdf97-4194-488d-9591-c1ea711882e5",
          "org_refno": "nxson_15-XBH.CHUNG.260325",
          "inv_refid": "4c5cdf97-4194-488d-9591-c1ea711882e5",
          "in_outward_refid": "4c5cdf97-4194-488d-9591-c1ea711882e5",
          "exchange_rate": 1,
          "journal_memo": "",
          "account_object_code": "KH00001",
          "account_object_name": "CÔNG TY TNHH THƯƠNG MẠI VÀ DỊCH VỤ NHẬT THÀNH",
          "account_object_address": "Tổ 7, phường Đức Xuân, thành phố Bắc Kạn, tỉnh Bắc Kạn.",
          "discount_type": 0,
          "discount_rate_voucher": 0,
          "branch_id": "aa7cc812-c271-4a7a-bb01-169a9ffad5a0",
          "is_sale_with_outward": true,
          "posted_date": "2025-05-22 08:41:56.857",
          "refdate": "2025-05-22 08:41:56.857",
          "due_day": "30",
          "due_date": "2025-05-22 08:41:56.857",
          "in_outward": {
            "refid": "4c5cdf97-4194-488d-9591-c1ea711882e5",
            "reftype": "2020",
            "account_object_code": "KH00001",
            "account_object_name": "CÔNG TY TNHH THƯƠNG MẠI VÀ DỊCH VỤ NHẬT THÀNH",
            "account_object_address": "Tổ 7, phường Đức Xuân, thành phố Bắc Kạn, tỉnh Bắc Kạn.",
            "journal_memo": "",
            "posted_date": "2025-05-22 08:41:56.857",
            "refdate": "2025-05-22 08:41:56.857",
            "refno_finance": "15-XBH.CHUNG.260325"
          },
          "detail": [
            {
              "sort_order": 0,
              "quantity": "9.0",
              "unit_price": "0.0",
              "amount_oc": ".0000",
              "amount": ".0000",
              "vat_rate": "0.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "exchange_rate_operator": "*",
              "is_description": false,
              "inventory_item_code": "VT00001",
              "inventory_item_name": "Khóa A105 - Khóa hệ bảng trượt SS03",
              "inventory_item_description": "",
              "description": "Khóa A105 - Khóa hệ bảng trượt SS03",
              "stock_code": "KHO01",
              "stock_name": "Hưng Yên",
              "unit_name": "Cái",
              "project_work_code": null,
              "project_work_name": null,
              "account_object_code": "KH00001",
              "account_object_name": "CÔNG TY TNHH THƯƠNG MẠI VÀ DỊCH VỤ NHẬT THÀNH",
              "organization_unit_code": "B2BHN",
              "organization_unit_name": "PHÒNG B2B HN",
              "department_name": "PHÒNG B2B HN"
            }
          ]
        }
      ]
    }
```

### Chứng từ › Hóa đơn bán hàng — Đẩy yêu cầu sinh chứng từ Hóa đơn bán hàng

`POST /amiskt/v1/save`  (item=postamisktv1save2)

API đẩy yêu cầu sinh chứng từ Hóa đơn bán hàng (voucher_type = 11) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Hóa đơn bán hàng.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Hóa đơn bán hàng). Chi tiết Xem cấu trúc voucher - Hóa đơn bán hàng _vd: Xem cấu trúc voucher - Hóa đơn bán hàng_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Hóa đơn bán hàng (sa_invoice)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 11 |
| org_refid | String | x | ID của chứng từ dữ liệu gốc |
| org_reftype | Int? | | Loại chứng từ gốc |
| org_refno | String | x | Số chứng từ gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| account_object_address | String | | Địa chỉ |
| account_object_bank_account | String | | Tài khoản của khách hàng |
| account_object_bank_name | String | | Tên tài khoản ngân hàng |
| account_object_code | String | x | Mã đối tượng |
| account_object_id | Guid | x | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | x | Tên đối tượng |
| account_object_tax_code | String | | Mã số thuế của khách hàng |
| branch_id | Guid | | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| buyer | String | | Người mua hàng |
| common_inventory_name | String | | Tên mặt hàng chung |
| container_no | String | | Số container |
| contract_code | String | | Số hợp đồng |
| contract_date | DateTime | | Ngày hợp đồng |
| currency_id | String | | Loại tiền |
| discount_rate_voucher | Decimal | | Tỷ lệ chiết klhấu theo mặt hàng (Default = 0) |
| discount_type | Int | | Loại chiết khấu (Default = 0) |
| employee_code | String | | Mã nhân viên bán hàng |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Nhân viên/ nhân viên bán hàng |
| exchange_rate | Decimal | | Tỉ giá hối đoái |
| include_invoice | Int | | Có đính kèm hóa đơn không? 0: Không kèm hóa đơn; 1: Nhận kèm hóa đơn; 2: Không có hóa đơn |
| inv_date | DateTime | x | Ngày hóa đơn |
| inv_no | String | | Số hóa đơn |
| inv_series | String | | Ký hiệu hóa đơn |
| inv_template_no | String | | Mẫu số hóa đơn |
| inv_type_id | Int | | Loại hóa đơn: 1.Hóa đơn giá trị gia tăng; 2.Hóa đơn bán hàng; 3.Phiếu xuất kho kiêm vận chuyển hàng hóa nội bộ; 4.Phiếu xuất kho gửi bán hàng đại lý; 5.Hóa đơn xuất khẩu; 6.Hóa đơn bán hàng (dành cho tổ chức, cá nhân trong khu phi thuế quan) |
| is_branch_issued | Bool | | Hóa đơn được cấp bởi chi nhánh (Default = false) |
| is_invoice_replace | Bool | | Là hóa đơn thay thế (Default = false) |
| is_paid | Bool | | Đã thanh toán đủ (Default = false) |
| is_posted | Bool | | Đã hạch toán (Default = false) |
| is_posted_last_year | Bool | | Đã hạch toán năm trước (Default = false) |
| payment_method | String | | Hình thức thanh toán |
| place_of_delivery | String | | Địa điểm giao hàng |
| place_of_receipt | String | | Địa điểm nhận hàng |
| reftype | Int | x | Loại chứng từ 3560: Hóa đơn bán hàng hóa, dịch vụ trong nước 3561: Hóa đơn bán hàng xuất khẩu 3562: Hóa đơn bán hàng đại lý bán đúng giá 3563: Hóa đơn bán hàng ủy thác xuất khẩu 3564: Hóa đơn trả lại hàng mua 3565: Hóa đơn giảm giá hàng bán 3567: Hóa đơn điều chỉnh tăng 3568: Hóa đơn điều chỉnh giảm 3569: Hóa đơn điều chỉnh Thông tin |
| contract_code | String | | Số hợp đồng sử dụng khi reftype =3561|3563 |
| contract_date | String | | Ngày hợp đồng sử dụng khi reftype =3561|3563 |
| place_of_receipt | String | | Địa điểm nhận hàng sử dụng khi reftype =3561|3563 |
| bill_of_lading_no | String | | Số vận đơn sử dụng khi reftype =3561|3563 |
| container_no | String | | Số container sử dụng khi reftype =3561|3563 |
| transport_name | String | | Đơn vị vận chuyển sử dụng khi reftype =3561|3563 |
| reftype_name | String | | Tên loại chứng từ |
| transport_name | String | | Đơn vị vận chuyển |
| detail | List | | Xem mô tả sa_invoice_detail |

**Thông tin khác - sa_invoice**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| adjust_inv_date | DateTime? | | |
| adjust_inv_no | string | | |
| adjust_inv_series | string | | Ký hiệu hóa đơn của chứng từ gốc |
| adjust_inv_template_no | string | | Mẫu số của hóa đơn gốc |
| adjust_journal_memo | string | | Lý do điều chỉnh |
| adjust_purchase_purpose_id | Guid? | | |
| adjust_refid | Guid? | | |
| adjust_reftype | int? | | |
| adjust_t_acareer_group_id | int? | | |
| adjust_vat_rate | decimal | | |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng JSON |
| bill_of_lading_no | string | | Số vận đơn |
| created_by | string | | |
| created_date | DateTime? | | |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| is_attach_list | bool? | | In kèm bảng kê |
| list_date | DateTime? | | Ngày in bảng kê |
| list_no | string | | Số bảng kê |
| modified_by | string | | |
| modified_date | DateTime? | | |
| sa_invoice_request_refid | Guid? | | |
| total_amount | decimal | | Giá trị hóa đơn quy đổi |
| total_amount_oc | decimal | | Giá trị hóa đơn |
| total_discount_amount | decimal | | Tiền chiết khấu quy đổi |
| total_discount_amount_oc | decimal | | Tiền chiết khấu |
| total_sale_amount | decimal | | Tổng tiền hàng quy đổi |
| total_sale_amount_oc | decimal | | Tổng tiền hàng |
| total_vat_amount | decimal | | Tiền thuế GTGT quy đổi |
| total_vat_amount_oc | decimal | | Tiền thuế GTGT |
| publish_taxcode_status | int | | Trạng thái phát hành của cơ quan thuế: 0 = None; 1 = Chờ cấp mã; 2 = Đã cấp mã; 3 = Từ chối cấp mã; 4 = Gửi lỗi |
| publish_status | int | | Trạng thái phát hành hóa đơn: -1 = All; 0 = Chưa gửi; 1 = Đợi gửi; 2 = Đang gửi; 3 = Đã gửi; 4 = Phát hành lỗi |
| publish_taxcode | string | | Mã cơ quan thuế. Nếu có giá trị, phần mềm tự gán lại publish_status = 3, publish_taxcode_status = 2 |
| transaction_id | string | | Mã tra cứu (hóa đơn chưa phát hành thì không cần truyền) |
| company_tax_code | string | | Mã số thuế |
| inv_link_code | string | | Mã tra cứu hóa đơn |
| inv_link | string | | Link tra cứu hóa đơn |

**Mô tả thông tin sa_invoice_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| amount | Decimal | x | Thành tiền QĐ (Default = 0) |
| amount_after_tax | Decimal | | (Default = 0) |
| amount_oc | Decimal | x | Thành tiền (Default = 0) |
| description | Stringx | x | Tên hàng |
| discount_amount | Decimal | | Tiền CK QĐ (Default = 0) |
| discount_amount_oc | Decimal | | Tiền CK (Default = 0) |
| discount_rate | Decimal | | Tỷ lệ CK (Default = 0) |
| exchange_rate_operator | String | x | Toán tử quy đổi |
| expiry_date | DateTime | | Ngày hết hạn |
| is_description | Bool | | Là dòng diễn giải (Default = false) |
| inventory_item_code | String | x | Mã hàng hóa/ vật tư |
| inventory_item_id | Guid | x | ID hàng hóa/ Vật tư (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_name | String | x | Tên vật tư hàng hoá |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu 4: Công cụ, dụng cụ |
| is_promotion | Bool | | Là hàng khuyến mại |
| lot_no | String | | Số lô |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị tính chính (Default = 1) |
| main_quantity | Decimal | x | Số lượng theo đơn vị tính chính (Default = 0) |
| main_unit_id | Guid | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị tính chính |
| main_unit_price | Decimal | x | Đơn giá theo đơn vị tính chính |
| not_in_vat_declaration | Bool | | HHDV không tổng hợp trên tờ khai GTGT (Default = false) |
| quantity | Decimal | x | Số lượng (Default = 0) |
| sort_order | Int | x | Số thứ tự (Default = false) |
| tax_type | Int | | Loại thuế 1: Tăng thuế đầu ra 2: Giảm thuế đầu ra 3: Tăng thuế đầu vào 4: Giảm thuế đầu vào |
| unit_id | Guid | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price | Decimal | x | Đơn giá (Default = 0) |
| unit_price_after_tax | Decimal | x | Đơn giá sau thuế (Default = 0) |
| vat_account | String | | Tài khoản thuế |
| vat_amount | Decimal | | Tiền thuế GTGT QĐ |
| vat_amount_oc | Decimal | | Tiền thuế GTGT |
| vat_rate | Decimal | | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |

**Thông tin khác - sa_invoice_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK của master Hóa đơn xuất |
| ta_career_group_id | int? | | ID nhóm ngành nghề |

**Mô tả thông tin einvoice_status**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| invoice_refid | string | | ID tham chiếu của hóa đơn (trùng với refid của sa_invoice) |
| publish_status | int | | Trạng thái phát hành hóa đơn: -1 = All; 0 = Chưa gửi; 1 = Đợi gửi; 2 = Đang gửi; 3 = Đã gửi; 4 = Phát hành lỗi |
| email_sent_times | int | | Số lần đã gửi email (mặc định 0) |
| convert_to_paper_times | int | | Số lần chuyển đổi sang hóa đơn giấy (mặc định 0) |
| view_einvoice_times | int | | Số lần xem hóa đơn điện tử |
| send_email_status | int | | Trạng thái gửi email: 0 = Chưa gửi; 1 = Chờ gửi; 2 = Đang gửi; 3 = Đã gửi; 4 = Gửi lỗi; 7 = Hóa đơn giấy, không có trạng thái gửi hóa đơn (trống); -99 = Không trống |
| payment_method_invoice_type | nullable | | Loại phương thức thanh toán |
| created_date | datetime | | Ngày tạo |
| modified_date | datetime | | Ngày sửa đổi |
| date_send_email | datetime | | Ngày gửi email |
| is_invoice_deleted | bool | | Hóa đơn đã bị xóa |
| is_invoice_receipted | bool | | Hóa đơn đã được ghi nhận |
| publish_taxcode | string | | Mã cơ quan thuế. Nếu có giá trị, phần mềm tự động gán lại publish_status = 3 và publish_taxcode_status = 2 |
| transaction_id | string | | Mã tra cứu (hóa đơn chưa phát hành thì không cần truyền) |
| deleted_reason | nullable | | Lý do xóa |
| created_by | string | | Người tạo |
| modified_by | string | | Người sửa đổi |
| receiver_name | string | | Tên người nhận |
| receiver_email | string | | Email người nhận |
| receiver_name_full | string | | Tên đầy đủ của người nhận |
| receiver_email_full | string | | Email đầy đủ của người nhận |
| company_tax_code | string | | Mã số thuế công ty |
| payment_method_publish | string | | Phương thức thanh toán đã phát hành |
| business_area | int | | Lĩnh vực kinh doanh (xem trên phần thông tin công ty) |
| user_id | string | | ID người dùng |
| is_invoice_cancel | bool | | Hóa đơn đã bị hủy |
| decree_invoice | int | | Nghị định áp dụng cho hóa đơn |
| send_publish_tax_status | int | | Trạng thái gửi mã CQT: -1 = All; 0 = Mặc định; 1 = Đã gửi; 2 = Chưa gửi; 3 = Gửi lỗi |
| publish_taxcode_status | int | | Trạng thái phát hành của CQT: 0 = Mặc định; 1 = Chờ cấp mã; 2 = Đã cấp mã; 3 = Từ chối cấp mã; 4 = Gửi lỗi |
| message_code | string | | Mã thông điệp |
| branch_id | string | | ID chi nhánh |
| is_send_email | bool | | Đã gửi email |
| is_reject_handler | bool | | Đã từ chối xử lý |
| is_adjusted_invoice | bool | | Là hóa đơn điều chỉnh |
| is_replaced_invoice | bool | | Là hóa đơn thay thế |
| send_tax_office_status | int | | Trạng thái gửi cơ quan thuế |
| is_signature | bool | | Có chữ ký số hay không |
| inv_type_id | int | | 0 = Hóa đơn bị lỗi; 1 = Hóa đơn GTGT; 2 = Hóa đơn bán hàng; 3 = Hóa đơn xuất khẩu; 4 = Hóa đơn GTGT; 5 = Hóa đơn GTGT; 6 = Hóa đơn bán hàng (dành cho tổ chức, cá nhân trong khu phi thuế quan); 8 = Tem, vé, thẻ |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "voucher_type": 11,
          "org_refid": "11D6C806-B3DD-4308-BEAF-54AA1C8F1D03",
          "org_refcode": "11D6C806-B3DD-4308-BEAF-54AA1C8F1D03",
          "org_refno": "chung_tu_ban_hang full",
          "org_reftype": 1510,
          "org_reftype_name": "hóa đơn bán hàng",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
          "employee_id": "9ca66053-c3b9-4edd-90ef-4ed356940a70",
          "discount_type": 2,
          "discount_rate_voucher": 9,
          "inv_date": "{{currentDate}}",
          "is_posted": true,
          "reftype": 3560,
          "exchange_rate": 1,
          "account_object_name": "nxson - tên khách hàng",
          "account_object_code": "nxson_makh02",
          "employee_name": "Nguyễn Phương Thảo",
          "employee_code": "NV000001",
          "account_object_address": "nxson - địa chỉ khách hàng",
          "account_object_tax_code": "0101243150-198",
          "account_object_bank_account": "tk ngân hàng",
          "payment_method": "TM/CK",
          "buyer": "người mua hàng",
          "currency_id": "VND",
          "is_created_savoucher": 1,
          "invoice_type": 0,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn",
          "detail": [
            {
              "inventory_item_id": "5ca6dbf1-218a-4172-b6ff-f6e6ac2d13c1",
              "unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
              "main_unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "sort_order": 1,
              "is_promotion": false,
              "not_in_vat_declaration": false,
              "quantity": 1,
              "unit_price": 500000,
              "amount_oc": 500000,
              "amount": 500000,
              "discount_rate": 2,
              "main_unit_price": 500000,
              "main_convert_rate": 1,
              "main_quantity": 1,
              "discount_amount_oc": 10000,
              "discount_amount": 10000,
              "vat_rate": -3,
              "other_vat_rate": 3,
              "vat_amount_oc": 14700,
              "vat_amount": 14700,
              "description": "nxson_diễn giải khi bán",
              "inventory_item_name": "nxson_tên hàng hóa",
              "inventory_item_code": "nxson_hh001",
              "unit_name": "Bao",
              "main_unit_name": "Bao",
              "exchange_rate_operator": "*",
              "account_object_name": "nxson - tên khách hàng",
              "account_object_code": "nxson_makh02",
              "stock_code": "nxson_makho",
              "inventory_item_type": 0,
              "stock_name": "nxson tên kho"
            }
          ]
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Trả lại hàng bán — Đẩy yêu cầu sinh chứng từ Trả lại hàng bán

`POST /amiskt/v1/save`  (item=postamisktv1save3)

API đẩy yêu cầu sinh chứng từ Trả lại hàng bán (voucher_type = 12) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Trả lại hàng bán.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Trả lại hàng bán). Chi tiết cấu trúc voucher xem cấu trúc voucher — Trả lại hàng bán. _vd: Cấu trúc voucher — Trả lại hàng bán_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Trả lại hàng bán (sa_return)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 12 |
| detail | Object | x | Chi tiết chứng từ |
| in_inward | Object | | Thông tin phiếu nhập kho (sử dụng khi là chứng từ bán hàng kiêm phiếu xuất) |
| pu_invoice | Object | x | Thông tin hóa đơn nhận |
| org_refid | String | x | ID của chứng từ dữ liệu gốc |
| org_reftype | Int? | | Loại chứng từ gốc |
| org_refno | String | x | Số chứng từ gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| account_object_address | String | | Địa chỉ khách hàng |
| account_object_code | String | | Mã đối tượng |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên khách hàng |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| created_by | String | | Người tạo |
| created_date | DateTime? | | Ngày tạo |
| currency_id | String | x | Loại tiền |
| discount_rate_voucher | Decimal | | Tỷ lệ chiết klhấu theo mặt hàng |
| discount_type | Int? | | Loại chiết khấu: 0: Không chiết khấu 1: Theo mặt hàng 2: Theo % hóa đơn 3: Theo số tiền trên tổng hóa đơn |
| employee_code | String | | Mã nhân viên |
| employee_id | Guid? | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên |
| exchange_rate | Decimal | x | Tỉ giá hối đoái |
| in_reforder | DateTime? | | Giờ nhập xuất |
| inv_date | DateTime? | x | Ngày hoá đơn |
| inv_no | String | x | Số hoá đơn |
| inv_series | String | x | Ký hiệu hoá đơn |
| is_created_in_inward_last_year | Bool? | | Đã lập phiếu nhập năm trước |
| is_posted_finance | Bool? | | Trạng thái ghi sổ Sổ tài chính |
| is_return_with_inward | Bool? | x | Có kèm phiếu nhập kho không? |
| inv_info_type | Int | | Trạng thái lập hóa đơn (mặc định = 3) 1 - Người bán xuất hóa đơn điều chỉnh 2 - Không có hóa đơn 3 - Người mua xuất hóa đơn |
| journal_memo | String | | Diễn giải |
| modified_by | String | | Chỉnh Người sửa |
| modified_date | DateTime? | | Ngày chỉnh sửa |
| posted_date | DateTime? | x | Ngày hạch toán |
| refdate | DateTime? | x | Ngày chứng từ |
| receiver | String | | Người nhận |
| refno_finance | String | | Số chứng từ |
| reftype | Int? | x | Loại chứng từ 3540: Hàng bán bị trả lại - Giảm trừ công nợ 3541: Hàng bán bị trả lại - Tiền mặt 3542: Bán đại lý bán đúng giá - Giảm trừ công nợ 3543: Bán đại lý bán đúng giá - Tiền mặt 3544: Bán hàng ủy thác xuất khẩu - Giảm trừ công nợ 3545: Bán hàng ủy thác xuất khẩu - Tiền mặt |
| detail | List | | Xem mô tả sa_return_detail |
| in_inward | in_inward | | Thông tin nhập kho - Xem mô tả in_inward |
| pu_invoice | pu_invoice | | Thông tin hóa đơn hoàn - Xem mô tả pu_invoice |

**Thông tin khác - sa_return**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng JSON |
| caba_amount | decimal | | |
| caba_amount_oc | decimal | | |
| cash_book_posted_date | DateTime? | | Ngày ghi sổ thủ quỹ |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| document_included | string | | Tài liệu kèm theo |
| einvoice_import_type | int? | | Nhập khẩu hóa đơn điện tử của hãng nào |
| einvoice_transaction_id | string | | Mã tra cứu hóa đơn điện tử |
| is_posted_cash_book_finance | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ tài chính) |
| is_posted_cash_book_management | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ quản trị) |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| pu_invoice_refid | Guid? | | ID của hóa đơn nhận |
| refid | Guid? | | |
| refno_management | string | | Số chứng từ Phiếu chi/Chứng từ ghi giảm công nợ (sổ quản trị) |
| reforder | long? | | Số thứ tự nhập chứng từ |
| supplier_code | string | | Mã đơn vị giao đại lý, đơn vị ủy thác |
| supplier_id | Guid? | | Đơn vị giao đại lý/Đơn vị ủy thác |
| supplier_name | string | | Tên đơn vị giao đại lý/Đơn vị ủy thác |
| total_amount | decimal | | Tổng tiền quy đổi = TotalSaleAmount + TotalTaxAmount - TotalDiscountAmount |
| total_amount_oc | decimal | | Tổng tiền = TotalSaleAmountOC + TotalTaxAmountOC - TotalDiscountAmountOC |
| total_discount_amount | decimal | | Tổng tiền chiết khấu quy đổi |
| total_discount_amount_oc | decimal | | Tổng tiền chiết khấu |
| total_sale_amount | decimal | | Tổng tiền quy đổi của hóa đơn chưa có thuế |
| total_sale_amount_oc | decimal | | Tổng tiền của hóa đơn chưa có thuế |
| total_vat_amount | decimal | | Tổng tiền thuế quy đổi |
| total_vat_amount_oc | decimal | | Tổng tiền thuế nguyên tệ |

**Mô tả thông tin sa_return_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| bank_account_id | Guid? | | ID tài khoản ngân hàng |
| bank_account_number | String | | Số tài khoản ngân hàng |
| bank_name | String | | Tên chi nhánh của tài khoản ngân hàng |
| cost_account | String | x | Tài khoản giá vốn |
| cost_amount_finance | Decimal | | Tiền vốn theo sổ tài chinh |
| credit_account | String | x | TK Có (TK tiền) |
| debit_account | String | x | TK Nợ (TK trả lại) |
| discount_account | String | | TK chiết khấu |
| discount_amount | Decimal | | Tiền chiết khấu quy đổi |
| discount_amount_oc | Decimal | | Tiền chiết khấu |
| discount_rate | Decimal | | Tỷ lệ chiết khấu |
| exchange_rate_operator | String | x | Toán tử quy đổi *= nhân; / = chia (mặc định là nhân) |
| inventory_item_id | Guid? | x | ID hàng hóa/ Vật tư (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_code | String | x | Mã hàng |
| inventory_item_name | String | x | Tên vật tư |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| inventory_resale_type_id | Int? | x | Hàng hóa ký gửi, bán hộ 1: Hàng hóa giữ hộ, gia công 2: Hàng hóa bán hộ, ký gửi 0: Khác |
| description | String | x | Diễn giải |
| is_description | Bool? | | Đánh dấu dòng diễn giải |
| is_promotion | Bool? | | Là hàng khuyến mại |
| is_un_update_outward_price | Bool? | | Không cho phép cập nhật giá xuất kho |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính |
| main_unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị chính |
| main_unit_price | Decimal | x | Đơn giá theo đơn vị chính |
| not_in_vat_declaration | Bool? | x | HHDV không tổng hợp trên tờ khai GTGT |
| purchase_purpose_id | String | x | Mã nhóm hàng hóa dịch vụ Cần truyền purchase_purpose_id tương ứng của mỗi loại để tự động mapping trên hệ thống Amis Kế toán { "purchase_purpose_code": "1", "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8", "purchase_purpose_name": "Hàng hoá, dịch vụ dùng riêng cho SXKD chịu thuế GTGT và sử dụng cho các hoạt động cung cấp hàng hoá, dịch vụ không kê khai, nộp thuế GTGT đủ điều kiện khấu thuế" }, { "purchase_purpose_code": "2", "purchase_purpose_id": "d1609311-93aa-41c3-9d24-020bb6d47af5", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng chung cho SXKD chịu thuế và không chịu thuế đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "3", "purchase_purpose_id": "dcf4c47b-dd5b-4e2b-a524-4dbf6f815339", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng cho dự án đầu tư đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "4", "purchase_purpose_id": "1145d797-1304-446a-8fe9-d8b94f4568e2", "purchase_purpose_name": "Hàng hóa, dịch vụ không đủ điều kiện khấu trừ" }, { "purchase_purpose_code": "5", "purchase_purpose_id": "c1c27910-be49-470e-a9de-f32321b9d12e", "purchase_purpose_name": "Hàng hóa, dịch vụ không phải tổng hợp trên tờ khai 01\/ GTGT" } |
| quantity | Decimal | x | Số lượng |
| amount | Decimal | x | Thành tiền quy đổi |
| amount_oc | Decimal | x | Thành tiền |
| sort_order | Int? | x | Thứ tự sắp xếp các dòng chi tiết |
| stock_account | String | x | Tài khoản kho |
| stock_code | String | x | Mã kho |
| stock_id | Guid? | x | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| stock_name | String | x | Tên kho |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price | Decimal | x | Đơn giá theo đơn vị tính |
| vat_account | String | | TK Thuế |
| vat_amount | Decimal | | Tiền thuế quy đổi |
| vat_amount_oc | Decimal | | Tiền thuế nguyên tệ |
| vat_description | String | | Diễn giải thuế |
| vat_rate | Decimal | | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |
| lot_no | String | | Số lô |
| expiry_date | DateTime? | | Hạn dùng |
| | String | | ID công trình - có thể chỉ cần dùng project_work_code để mapping với danh mục |
| | String | | Mã công trình |
| | String | | Tên công trình |

**Thông tin khác - sa_return_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| cash_out_amount_finance | decimal | | Quy đổi theo tỷ giá xuất quỹ sổ tài chính |
| cash_out_amount_management | decimal | | Quy đổi theo tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_account_number_finance | string | | Tài khoản xử lý chênh lệch tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_account_number_management | string | | Tài khoản xử lý chênh lệch tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_amount_finance | decimal | | Chênh lệch tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_amount_management | decimal | | Chênh lệch tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_vat_amount_finance | decimal | | Chênh lệch tiền thuế |
| cash_out_diff_vat_amount_management | decimal | | Chênh lệch tiền thuế |
| cash_out_exchange_rate_finance | decimal | | Tỷ giá xuất quỹ sổ tài chính |
| cash_out_exchange_rate_management | decimal | | Tỷ giá xuất quỹ sổ quản trị |
| cash_out_vat_amount_finance | decimal | | Tiền thuế quy đổi theo tỷ giá xuất quỹ sổ tài chính |
| cash_out_vat_amount_management | decimal | | Tiền thuế quy đổi theo tỷ giá xuất quỹ sổ quản trị |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_detail_id | Guid? | | Chi tiết dòng hàng trên Hợp đồng bán - không nhận qua API, chương trình tự gán khi ghép mã hàng |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| cost_amount_management | decimal | | Tiền vốn theo sổ quản trị - Thông tin chưa hỗ trợ kết nối |
| cost_main_unit_price_finance | decimal | | Đơn giá vốn theo sổ quản trị - Thông tin chưa hỗ trợ kết nối |
| cost_main_unit_price_management | decimal | | Thông tin chưa hỗ trợ kết nối |
| cost_unit_price_management | decimal | | Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| einvoice_item_name | string | | |
| expense_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| inward_ref_detail_id | Guid? | | |
| inward_refid | Guid? | | RefID của chứng từ nhập kho |
| job_code | string | | Mã đối tượng tập hợp chi phí |
| job_id | Guid? | | Đối tượng THCP - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| order_code | string | | Mã đơn hàng (bán hàng) - Thông tin chưa hỗ trợ kết nối |
| order_id | Guid? | | ID đơn hàng - Thông tin chưa hỗ trợ kết nối |
| organization_unit_code | string | | Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| outward_ref_detail_id | Guid? | | ID của chứng từ xuất kho |
| outward_refid | Guid? | | |
| outward_refno_finance | string | | Số phiếu xuất |
| outward_refno_management | string | | Số phiếu xuất - Thông tin chưa hỗ trợ kết nối |
| panel_height_quantity | decimal | | Chiều cao |
| panel_length_quantity | decimal | | Chiều dài |
| panel_quantity | decimal | | Lượng |
| panel_radius_quantity | decimal | | Bán kính |
| panel_width_quantity | decimal | | Chiều rộng |
| pu_invoice_refid | Guid? | | ID của hóa đơn nhận (lấy dữ liệu để ghi sổ TaxLedger) - Thông tin chưa hỗ trợ kết nối |
| sa_order_ref_detail_id | Guid? | | |
| sa_voucher_ref_detail_id | Guid? | | RefDetailID của chứng từ bán hàng |
| sa_voucher_refid | Guid? | | RefID của chứng từ bán hàng |
| ta_career_group_id | int? | | ID nhóm ngành nghề |
| un_resonable_cost | bool? | | |

**Mô tả thông tin in_inward**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| reftype | Int | x | Loại chứng từ 2013: Nhập kho từ hàng bán trả lại |
| reftype_name | String | | Tên loại chứng từ |
| refdate | DateTime | x | Ngày phiếu nhập |
| posted_date | DateTime | x | Ngày hạch toán |
| account_object_id | Guid | x | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | x | Mã khách hàng |
| account_object_name | String | x | Tên khách hàng |
| account_object_address | String | | Địa chỉ |
| contact_name | String | | Người giao hàng |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| currency_id | String | | Loại tiền tệ |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_code | String | | Mã nhân viên |
| employee_name | String | | Tên nhân viên |
| exchange_rate | Decimal | | Tỷ giá |
| in_reforder | DateTime | x | Ngày hạch toán |
| is_return_with_inward | Bool | x | Trả lại nhập vào kho |
| unit_price_method | Int? | | Đơn giá nhập kho 0 - Lấy từ đơn giá BQCK 1 - Nhập đơn giá bằng tay |
| journal_memo | String | x | Diễn giải |

**Mô tả thông tin pu_invoice**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| reftype | Int? | x | Loại chứng từ: 3403: Hóa đơn hàng bán bị trả lại |
| refdate | Datetime? | x | Ngày chứng từ (Chi tiền mặt/ Chứng từ ghi nợ) |
| posted_date | Datetime? | x | Ngày hạch toán (Chi tiền mặt/ Chứng từ ghi nợ) |
| inv_date | Datetime? | x | Ngày hóa đơn |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã nhà cung cấp |
| account_object_name | String | | Tên nhà cung cấp/ khách hàng/ cán bộ |
| account_object_address | String | | Địa chỉ người nhận |
| inv_template_no | String | x | Mẫu số hóa đơn |
| inv_series | String | x | Ký hiệu hóa đơn |
| inv_no | String | x | Số hóa đơn |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "voucher_type": "12",
          "org_refid": "84471943-0f49-4c7c-afa6-74e3f3dbdb79",
          "org_refno": "nxson_1-NHT.CHUNG.120425",
          "account_object_address": "610 Đường Láng, Phường Láng Hạ, Quận Đống Đa, Hà Nội ",
          "account_object_code": "B2BHN00505",
          "account_object_name": "CÔNG TY CỔ PHẦN KIDZONE ADVENTURES",
          "branch_id": "1f226249-bd04-4ac4-bbc9-64a8651356b8",
          "employee_code": "nvnsmb",
          "employee_name": "Nhân viên NS MB",
          "inv_date": "2025-04-12 14:41:00.000",
          "is_return_with_inward": 1,
          "journal_memo": "",
          "posted_date": "2025-04-12 14:41:00.000",
          "refdate": "2025-04-12",
          "reftype": 3540,
          "inv_info_type": 2,
          "in_inward": {
            "reftype": null,
            "reftype_name": null,
            "refdate": "2025-04-12 14:41:00.000",
            "posted_date": "2025-04-12 14:41:00.000",
            "account_object_address": null,
            "account_object_code": "B2BHN00505",
            "account_object_name": "CÔNG TY CỔ PHẦN KIDZONE ADVENTURES",
            "contact_name": null,
            "branch_id": "1f226249-bd04-4ac4-bbc9-64a8651356b8",
            "currency_id": null,
            "employee_id": null,
            "employee_code": "nvnsmb",
            "employee_name": "Nhân viên NS MB",
            "exchange_rate": null,
            "in_reforder": "2025-04-12 14:41:00.000",
            "is_return_with_inward": 1,
            "journal_memo": ""
          },
          "pu_invoice": {
            "refdate": "2025-04-12 14:41:00.000",
            "posted_date": "2025-04-12 14:41:00.000"
          },
          "detail": [
            {
              "sort_order": 0,
              "quantity": "1.0",
              "unit_price": 161500,
              "amount_oc": "161500.0000",
              "amount": "161500.0000",
              "vat_rate": "0.0",
              "vat_amount_oc": ".0000",
              "vat_amount": ".0000",
              "vat_account": "",
              "exchange_rate_operator": "*",
              "inventory_item_code": "F12M0406T200",
              "inventory_item_name": "Bảng Easyboard kt 400x600 HQ trắng",
              "inventory_resale_type_id": 0,
              "description": "Bảng Easyboard kt 400x600 HQ trắng",
              "is_description": false,
              "main_convert_rate": "1.0",
              "main_unit_name": "Chiếc",
              "stock_code": "HY",
              "stock_name": "Hưng Yên",
              "unit_name": "Chiếc"
            }
          ]
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Giảm giá hàng bán — Đẩy yêu cầu sinh chứng từ Giảm giá hàng bán

`POST /amiskt/v1/save`  (item=postamisktv1save18)

API đẩy yêu cầu sinh chứng từ Giảm giá hàng bán (voucher_type = 10) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Giảm giá hàng bán


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Giảm giá hàng bán). Chi tiết Xem cấu trúc voucher — Giảm giá hàng bán _vd: Xem cấu trúc voucher — Giảm giá hàng bán_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Giảm giá hàng bán (sa_discount)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 10 |
| detail | Object | x | Chi tiết chứng từ |
| pu_invoice | Object | | Thông tin hóa đơn nhận |
| org_refid | String | x | ID của chứng từ dữ liệu gốc |
| org_reftype | Int? | | Loại chứng từ gốc |
| org_refno | String | x | Số chứng từ gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| account_object_address | String | | Địa chỉ khách hàng |
| account_object_code | String | | Mã đối tượng |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên khách hàng |
| branch_id | Guid? | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| created_by | String | | Người tạo |
| created_date | DateTime? | | Ngày tạo |
| currency_id | String | | Loại tiền |
| discount_rate_voucher | Decimal | | Tỷ lệ chiết klhấu theo mặt hàng |
| discount_type | Int? | | Loại chiết khấu: 0: Không chiết khấu 1: Theo mặt hàng 2: Theo % hóa đơn 3: Theo số tiền trên tổng hóa đơn |
| employee_code | String | | Mã nhân viên |
| employee_id | Guid? | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên |
| exchange_rate | Decimal | | Tỉ giá hối đoái |
| inv_date | DateTime? | x | Ngày hoá đơn |
| inv_no | String | x | Số hoá đơn |
| inv_series | String | x | Ký hiệu hoá đơn |
| journal_memo | String | | Diễn giải |
| modified_by | String | | Chỉnh Người sửa |
| modified_date | DateTime? | | Ngày chỉnh sửa |
| posted_date | DateTime? | x | Ngày hạch toán |
| receiver | String | | Người nhận |
| refdate | DateTime? | x | Ngày chứng từ |
| refno_finance | String | | Số chứng từ |
| reforder | long? | | Số thứ tự nhập chứng từ |
| reftype | Int? | x | Loại chứng từ 3550: Giảm giá hàng bán - Giảm trừ công nợ 3551: Giảm giá hàng bán - Tiền mặt 3552: Giảm giá hàng bán - Giảm trừ công nợ 3553: Giảm giá hàng bán - Tiền mặt 3554: Giảm giá hàng bán - Giảm trừ công nợ 3555: Giảm giá hàng bán - Tiền mặt |
| detail | List | x | Xem mô tả sa_discount_detail |
| sa_invoice | sa_invoice | | Thông tin hóa đơn kèm theo - Xem mô tả sa_invoice |

**Thông tin khác - sa_discount**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng JSON |
| caba_amount | decimal | | |
| caba_amount_oc | decimal | | |
| cash_book_posted_date | DateTime? | | Ngày ghi sổ thủ quỹ |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| document_included | string | | Tài liệu kèm theo |
| is_posted_cash_book_finance | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ tài chính) |
| is_posted_cash_book_management | bool? | | Trạng thái ghi sổ thủ quỹ (Sổ quản trị) |
| is_posted_finance | bool? | | Trạng thái ghi sổ Sổ tài chính |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| sa_invoice_refid | Guid? | | RefID của hóa đơn xuất |
| supplier_code | string | | Mã đơn vị giao đại lý, đơn vị ủy thác |
| supplier_id | Guid? | | Đơn vị giao đại lý/Đơn vị ủy thác |
| supplier_name | string | | Tên đơn vị giao đại lý/Đơn vị ủy thác |
| total_amount | decimal | | Tổng tiền quy đổi |
| total_amount_oc | decimal | | Tổng tiền |
| total_discount_amount | decimal | | Tổng tiền chiết khấu quy đổi |
| total_discount_amount_oc | decimal | | Tổng tiền chiết khấu |
| total_sale_amount | decimal | | Tổng tiền quy đổi của hóa đơn chưa có thuế |
| total_sale_amount_oc | decimal | | Tổng tiền của hóa đơn chưa có thuế |
| total_vat_amount | decimal | | Tổng tiền thuế quy đổi |
| total_vat_amount_oc | decimal | | Tổng tiền thuế nguyên tệ |

**Mô tả thông tin sa_discount_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| amount | Decimal | x | Thành tiền quy đổi |
| amount_oc | Decimal | x | Thành tiền |
| bank_account_id | Guid? | | ID tài khoản ngân hàng |
| bank_account_number | String | | Số tài khoản ngân hàng |
| bank_name | String | | Tên chi nhánh của tài khoản ngân hàng |
| cost_account | String | x | Tài khoản giá vốn |
| cost_amount_finance | Decimal | | Tiền vốn theo sổ tài chinh |
| credit_account | String | x | TK Có |
| debit_account | String | x | TK Nợ |
| description | String | x | Diễn giải |
| discount_account | String | | TK chiết khấu |
| discount_amount | Decimal | | Tiền chiết khấu quy đổi |
| discount_amount_oc | Decimal | | Tiền chiết khấu |
| discount_rate | Decimal | | Tỷ lệ chiết khấu |
| exchange_rate_operator | String | x | Toán tử quy đổi *= nhân; / = chia |
| inventory_item_code | String | x | Mã hàng |
| inventory_item_id | Guid? | x | ID hàng hóa/ Vật tư (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_name | String | x | Tên vật tư |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| inventory_resale_type_id | Int? | x | Hàng hóa ký gửi, bán hộ 1: Hàng hóa giữ hộ, gia công 2: Hàng hóa bán hộ, ký gửi |
| is_description | Bool? | | Là dòng diễn giải |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính |
| main_unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị chính |
| main_unit_price | Decimal | x | Đơn giá theo đơn vị chính |
| not_in_vat_declaration | Bool? | | HHDV không tổng hợp trên tờ khai GTGT |
| quantity | Decimal | x | Số lượng |
| sort_order | Int? | x | Thứ tự sắp xếp các dòng chi tiết |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price | Decimal | x | Đơn giá theo đơn vị tính |
| vat_account | String | | TK Thuế |
| vat_amount | Decimal | | Tiền thuế quy đổi |
| vat_amount_oc | Decimal | | Tiền thuế nguyên tệ |
| vat_description | String | | Diễn giải thuế |
| vat_rate | Decimal | | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |
| | String | | ID công trình - có thể chỉ cần dùng project_work_code để mapping với danh mục |
| | String | | Mã công trình |
| | String | | Tên công trình |

**Thông tin khác - sa_discount_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| cash_out_amount_finance | decimal | | Quy đổi theo Tỷ giá xuất quỹ sổ tài chính |
| cash_out_amount_management | decimal | | Quy đổi theo Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_account_number_finance | string | | Tài khoản xử lý chênh lệch Tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_account_number_management | string | | Tài khoản xử lý chênh lệch Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_amount_finance | decimal | | Chênh lệch Tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_amount_management | decimal | | Chênh lệch Tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_vat_amount_finance | decimal | | Chênh lệch tiền thuế |
| cash_out_diff_vat_amount_management | decimal | | Chênh lệch tiền thuế |
| cash_out_exchange_rate_finance | decimal | | Tỷ giá xuất quỹ sổ tài chính |
| cash_out_exchange_rate_management | decimal | | Tỷ giá xuất quỹ sổ quản trị |
| cash_out_vat_amount_finance | decimal | | Tiền thuế quy đổi theo Tỷ giá xuất quỹ sổ tài chính |
| cash_out_vat_amount_management | decimal | | Tiền thuế quy đổi theo Tỷ giá xuất quỹ sổ quản trị |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_detail_id | Guid? | | Chi tiết dòng hàng trên Hợp đồng bán - không nhận qua API, chương trình tự gán khi ghép mã hàng |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày của hợp đồng bán - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| expense_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| job_code | string | | Mã ĐT tập hợp chi phí |
| job_id | Guid? | | Tên ĐT tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| order_code | string | | Mã đơn hàng (bán hàng) - Thông tin chưa hỗ trợ kết nối |
| order_id | Guid? | | Id đơn hàng - Thông tin chưa hỗ trợ kết nối |
| organization_unit_code | string | | Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| sa_invoice_refid | Guid? | | ID của hóa đơn xuất (mục đích dễ dàng join lấy lên Hóa đơn xuất) |
| sa_order_ref_detail_id | Guid? | | |
| sa_voucher_ref_detail_id | Guid? | | RefDetailID của chứng từ bán hàng |
| sa_voucher_refid | Guid? | | RefID của chứng từ bán hàng |
| ta_career_group_id | int? | | ID nhóm ngành nghề |
| un_resonable_cost | bool? | | |

**Mô tả thông tin sa_invoice**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên nhà cung cấp/ khách hàng/ cán bộ |
| account_object_address | String | | Địa chỉ người nhận |
| account_object_code | String | | Mã nhà cung cấp |
| reftype | Int? | x | Loại chứng từ 3565: Hóa đơn giảm giá hàng bán |
| refdate | Datetime? | x | Ngày chứng từ (Chi tiền mặt/ Chứng từ ghi nợ) |
| posted_date | Datetime? | x | Ngày hạch toán (Chi tiền mặt/ Chứng từ ghi nợ) |
| inv_date | Datetime? | x | Ngày hóa đơn |
| inv_template_no | String | x | Mẫu số hóa đơn |
| inv_series | String | x | Ký hiệu hóa đơn |
| inv_no | String | x | Số hóa đơn |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "detail": [
            {
              "sort_order": 1,
              "quantity": 1,
              "unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "unit_price": 20000,
              "unit_price_after_tax": 0,
              "main_unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "unit_name": "Bao",
              "main_unit_name": "Bao",
              "amount_oc": 20000,
              "amount": 20000,
              "discount_rate": 0,
              "main_convert_rate": 1,
              "main_quantity": 1,
              "discount_amount_oc": 0,
              "discount_amount": 0,
              "vat_rate": -3,
              "vat_amount_oc": 600,
              "vat_amount": 600,
              "other_vat_rate": 3,
              "vat_account": "33311",
              "vat_description": "Thuế GTGT - nxson_tên hàng hóa",
              "main_unit_price": 20000,
              "description": "nxson_diễn giải khi bán",
              "debit_account": "5111",
              "credit_account": "131",
              "exchange_rate_operator": "*",
              "discount_account": "5111",
              "inventory_item_id": "5ca6dbf1-218a-4172-b6ff-f6e6ac2d13c1",
              "inventory_item_code": "nxson_hh001",
              "inventory_item_name": "nxson_tên hàng hóa",
              "is_description": false
            }
          ],
          "sa_invoice": {
            "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
            "inv_date": "2024-07-29T00:00:00.000+07:00",
            "is_paid": false,
            "is_posted": true,
            "exchange_rate": 1,
            "employee_id": "9ca66053-c3b9-4edd-90ef-4ed356940a70",
            "employee_name": "Nguyễn Phương Thảo",
            "employee_code": "NV000001",
            "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
            "account_object_name": "nxson - tên khách hàng - hóa đơn",
            "account_object_code": "nxson_makh02",
            "account_object_address": "nxson - địa chỉ khách hàng - hóa đơn",
            "account_object_tax_code": "0101243150-198",
            "account_object_bank_account": "5348597",
            "payment_method": "TM/CK",
            "buyer": "người mua hàng",
            "currency_id": "VND",
            "invoice_status": 1,
            "invoice_type": 0,
            "reftype": 3565,
            "include_invoice": 1
          },
          "voucher_type": 10,
          "org_refid": "10e50ae7-260d-4556-8f3b-44c6476a0bf9",
          "org_refno": "GGBH0001",
          "org_reftype": 3550,
          "org_reftype_name": "Giảm giá hàng bán",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "account_object_id": "200d27b6-9728-4a17-b535-f325712d2929",
          "employee_id": "9ca66053-c3b9-4edd-90ef-4ed356940a70",
          "discount_type": 0,
          "refdate": "{{currentDate}}",
          "posted_date": "{{currentDate}}",
          "is_posted_finance": true,
          "refno_finance": "BGG00001",
          "account_object_name": "nxson - tên khách hàng",
          "account_object_address": "nxson - địa chỉ khách hàng",
          "journal_memo": "diễn giải",
          "currency_id": "VND",
          "employee_code": "NV000001",
          "employee_name": "Nguyễn Phương Thảo",
          "account_object_code": "nxson_makh02",
          "inv_date": "{{currentDate}}",
          "contact_name": "nxson - tên khách hàng",
          "reftype": 3550,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn"
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Chứng từ khác — Đẩy yêu cầu sinh chứng từ Chứng từ khác

`POST /amiskt/v1/save`  (item=postamisktv1save13)

API đẩy yêu cầu sinh chứng từ Chứng từ khác (voucher_type = 6) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Chứng từ khác.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Chứng từ khác). Chi tiết Xem cấu trúc voucher — Chứng từ khác _vd: Xem cấu trúc voucher — Chứng từ khác_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Chứng từ khác (gl_voucher)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 6 |
| detail | Object | x | Chi tiết chứng từ |
| account_object_code | String | x | Mã đối tượng |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên đối tượng |
| branch_id | Guid? | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| created_by | String | | Người tạo |
| created_date | DateTime? | | Ngày tạo |
| credit_account | String | | TK Có/ Tài khoản xử lý lãi khi đánh giá ngoại tệ cuối năm |
| cross_entry_date | DateTime? | | Ngày đối trừ |
| custom_field | String | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| currency_id | String | | Loại tiền |
| debit_account | String | | TK Nợ/ Tài khoản xử lý lỗ khi đánh giá ngoại tệ cuối năm |
| deduction_amount | Decimal | | Số thuế GTGT đầu vào được khấu trừ |
| deduction_amount_last_period | Decimal | | Thuế GTGT đầu vào được khấu trừ từ kỳ trước chuyển sang |
| deduction_amount_this_period | Decimal | | Thuế GTGT đầu vào được khấu trừ của kỳ này |
| dept_status | Int? | | Tình trạng đòi nợ: 0: nợ bình thường; 1: Nợ khó đòi; 2: Nợ không thể đòi |
| due_date | DateTime? | | Hạn thanh toán |
| employee_id | Guid? | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên |
| exchange_rate | Decimal | | Tỉ giá hối đoái |
| journal_memo | String | | Diễn giải/ Lý do |
| modified_by | String | | Người sửa |
| modified_date | DateTime? | | Ngày sửa |
| month | Int? | | Tháng tính Tỷ giá xuất quỹ |
| output_amount | Decimal | | Số thuế GTGT đầu ra dùng để hiển thị trên chứng từ khấu trừ thuế |
| posted_date | DateTime? | x | Ngày hạch toán |
| refdate | DateTime? | x | Ngày chứng từ |
| refno_finance | String | | Số chứng từ Sổ tài chính |
| reforder | long | | Số thứ tự chứng từ nhập vào database |
| reftype | Int? | x | Loại chứng từ 4010: Chứng từ nghiệp vụ khác |
| reftype_name | String | | Tên loại chứng từ |
| total_amount | Decimal | | Tổng số tiền quy đổi |
| total_amount_oc | Decimal | | Tổng số tiền |
| gl_voucher_type | Int? | x | 0: Khác 1: Hạch toán thuế TNDN phải nộp 2: Vay ngân hàng chuyển trả cho nhà cung cấp |
| year | Int? | | Năm tính Tỷ giá xuất quỹ |
| org_refid | Guid | x | Chứng từ trên dữ liệu gốc (trường bắt buộc) |
| org_refno | String | x | Số chứng từ trên dữ liệu gốc |
| org_reftype | Int | | Ký hiệu loại chứng từ trên dữ liệu gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| total_sale_amount_oc | Decimal | x | Tổng tiền hàng nguyên tệ |
| total_sale_amount | Decimal | x | Tổng tiền hàng quy đổi |
| total_amount_oc | Decimal | x | Tổng tiền thanh toán nguyên tệ |
| total_amount | Decimal | x | Tổng tiền thanh toán quy đổi |
| total_discount_amount_oc | Decimal | x | Chiết khấu nguyên tệ |
| total_discount_amount | Decimal | x | Chiết khấu quy đổi |
| total_vat_amount_oc | Decimal | x | Thuế GTGT nguyên tệ |
| total_vat_amount | Decimal | x | Thuế GTGT quy đổi |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả gl_voucher_detail |

**Thông tin khác - gl_voucher**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| advanced_amount | decimal | | |
| advanced_amount_oc | decimal | | |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng JSON |
| diff_amount | decimal | | |
| diff_amount_oc | decimal | | |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| is_executed | bool? | | |
| is_once_settlement_advance | bool? | | |
| is_posted_finance | bool? | | Trạng thái ghi sổ Sổ tài chính |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| paralell_refid | Guid? | | |
| period_type_vat_deduction | int? | | |
| receipt_type | bool? | | |
| refid | Guid? | | PK |
| refno_management | string | | Số chứng từ Sổ quản trị |

**Mô tả thông tin gl_voucher_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| account_object_code | String | | Mã đối tượng |
| account_object_id | Guid? | | Đối tượng Nợ (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục. |
| account_object_name | String | | Tên đối tượng Nợ |
| amount | Decimal | | Số tiền quy đổi/ Số chênh lệch trên Tỷ giá xuất quỹ |
| amount_oc | Decimal | | Số tiền |
| bank_account_id | Guid? | | ID tài khoản ngân hàng |
| bank_account_number | String | | Số tài khoản ngân hàng |
| bank_name | String | | Tên chi nhánh của tài khoản ngân hàng |
| cash_out_amount | Decimal | | Số tiền Quy đổi theo Tỷ giá xuất quỹ |
| cash_out_amount_oc | Decimal | | Số tiền đã xuất quỹ |
| cash_out_amount_org | Decimal | | Số tiền Quy đổi đã xuất quỹ (theo chứng từ gốc) |
| cash_out_currency_id | String | | Loại tiền Tỷ giá xuất quỹ |
| cash_out_exchange_rate | String | | Tỷ giá xuất quỹ bình quân |
| credit_account | String | x | TK Có |
| credit_account_object_code | String | | Mã đối tượng Có |
| credit_account_object_id | Guid? | | ID đối tượng Có (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| credit_account_object_name | String | | Tên đối tượng Có |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| debit_account | String | x | TK Nợ |
| debit_bank_name | String | | Tên ngân hàng của đối tượng Nợ |
| debit_bank_account | String | | Số TK ngân hàng của đối tượng Nợ |
| description | String | | Diễn giải |
| employee_code | String | | Mã nhân viên |
| employee_id | Guid? | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Tên nhân viên |
| inv_date | DateTime? | | Ngày hoá đơn |
| inv_no | String | | Số hoá đơn |
| inv_series | String | | Ký hiệu hoá đơn |
| inv_template_no | String | | Mẫu số hoá đơn |
| is_have_invoice | Bool? | | Có hóa đơn |
| is_list_on_tax_declaration | Bool? | | Kê lên tờ khai |
| not_include_invoice | Bool? | | Không có hóa đơn |
| purchase_purpose_code | String | | Mã nhóm hàng hoá dịch vụ |
| purchase_purpose_id | String | x | Mã nhóm hàng hóa dịch vụ Cần truyền purchase_purpose_id tương ứng của mỗi loại để tự động mapping trên hệ thống Amis Kế toán { "purchase_purpose_code": "1", "purchase_purpose_id": "ed4bd91d-83ac-4a26-b4c1-4bce85faecb8", "purchase_purpose_name": "Hàng hoá, dịch vụ dùng riêng cho SXKD chịu thuế GTGT và sử dụng cho các hoạt động cung cấp hàng hoá, dịch vụ không kê khai, nộp thuế GTGT đủ điều kiện khấu thuế" }, { "purchase_purpose_code": "2", "purchase_purpose_id": "d1609311-93aa-41c3-9d24-020bb6d47af5", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng chung cho SXKD chịu thuế và không chịu thuế đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "3", "purchase_purpose_id": "dcf4c47b-dd5b-4e2b-a524-4dbf6f815339", "purchase_purpose_name": "Hàng hóa, dịch vụ dùng cho dự án đầu tư đủ điều kiện khấu trừ thuế" }, { "purchase_purpose_code": "4", "purchase_purpose_id": "1145d797-1304-446a-8fe9-d8b94f4568e2", "purchase_purpose_name": "Hàng hóa, dịch vụ không đủ điều kiện khấu trừ" }, { "purchase_purpose_code": "5", "purchase_purpose_id": "c1c27910-be49-470e-a9de-f32321b9d12e", "purchase_purpose_name": "Hàng hóa, dịch vụ không phải tổng hợp trên tờ khai 01\/ GTGT" } |
| sort_order | Int? | x | Thứ tự sắp xếp các dòng chi tiết |
| ta_career_group_id | Guid? | | Nhóm ngành nghề: dùng cho TT trên doanh thu |
| tax_type | Int? | | Loại thuế: 1: Tăng thuế đầu ra, 2: Giảm thuế đầu ra, 3: Tăng thuế đầu vào, 4: Giảm thuế đầu vào |
| un_resonable_cost | Bool? | | Chi phí không hợp lý |
| vat_account | String | | TK thuế GTGT |
| vat_amount | Decimal | | Tiền thuế GTGT quy đổi |
| vat_amount_oc | Decimal | | Tiền thuế GTGT |
| vat_description | String | | Diễn giải thuế |
| vat_rate | Decimal | | Thuế suất: 0%: 0 5%: 5 8%: 8 10%: 10 KCT: -1 KKKNT: -2 KHAC: -3 |
| other_vat_rate | Decimal | | Thuế suất khác (bắt buộc phải truyền khi vat_rate = -3) |

**Thông tin khác - gl_voucher_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| business_type | int? | | |
| cash_out_amount_finance | decimal | | Quy đổi theo tỷ giá xuất quỹ sổ tài chính |
| cash_out_amount_management | decimal | | Quy đổi theo tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_account_number_finance | string | | Tài khoản xử lý chênh lệch tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_account_number_management | string | | Tài khoản xử lý chênh lệch tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_amount_finance | decimal | | Chênh lệch tỷ giá xuất quỹ sổ tài chính |
| cash_out_diff_amount_management | decimal | | Chênh lệch tỷ giá xuất quỹ sổ quản trị |
| cash_out_diff_vat_amount_finance | decimal | | Chênh lệch tiền thuế |
| cash_out_diff_vat_amount_management | decimal | | Chênh lệch tiền thuế sổ quản trị |
| cash_out_exchange_rate_finance | decimal | | Tỷ giá xuất quỹ sổ tài chính |
| cash_out_exchange_rate_management | decimal | | Tỷ giá xuất quỹ sổ quản trị |
| cash_out_vat_amount_finance | decimal | | Tiền thuế quy đổi theo tỷ giá xuất quỹ sổ tài chính |
| cash_out_vat_amount_management | decimal | | Tiền thuế quy đổi theo tỷ giá xuất quỹ sổ quản trị |
| contract_code | string | | Mã/Số hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 đến custom_field10) |
| credit_account_object_code | string | | |
| credit_account_object_id | Guid? | | Đối tượng Có |
| credit_account_object_name | string | | |
| last_exchange_rate | decimal | | |
| loan_agreement_refid | Guid? | | ID khế ước vay |
| loan_agreement_refno | string | | Số chứng từ khế ước vay |
| order_code | string | | Mã đơn hàng (bán hàng) |
| order_id | Guid? | | ID đơn hàng |
| organization_unit_code | string | | Mã phòng ban - Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Tên đơn vị - Thông tin chưa hỗ trợ kết nối |
| project_work_code | string | | Mã công trình - Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/Dự án - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| pu_contract_code | string | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | Hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trích yếu hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_order_refid | Guid? | | |
| purchase_purpose_code | string | | |
| purchase_purpose_id | Guid? | | |
| tax_account_object_address | string | | |
| tax_account_object_code | string | | |
| tax_account_object_id | Guid? | | |
| tax_account_object_name | string | | |
| tax_account_object_tax_code | string | | |
| vat_description | string | | |

**Body ví dụ**
```json
{
	"org_company_code": "{org_company_code}",
	"voucher": [
		{
			"voucher_type": 6,
			"org_refid": "199f156c-e5e3-41cc-8b42-9ddbf38ceadf_test071",
			"org_refno": "BH00001_test07",
			"org_reftype": 3531,
			"org_reftype_name": "Loại SAVoucher",
			"refno_finance": "BH00001_test07",
			"branch_id": "52149a27-3958-43fb-888f-c25fd2b082a0",
			"account_object_tax_code": "1900657792",
			"account_object_code": "KH00009",
			"account_object_name": "KH00009",
			"account_object_address": "Số 174 Láng, Phường Láng Hạ, Quận Đống Đa, Hà Nội",
			"detail": [
				{
					"inventory_item_code": "VT000009_Q10",
					"inventory_item_name": "VT000009_Q10",
					"inventory_item_type": 0,
					"quantity": 1.0,
					"main_quantity": 1.0,
					"unit_name": "Cái",
					"main_unit_name": "Cái",
					"unit_price": 20000.0,
					"main_unit_price": 20000.0,
					"main_convert_rate": 1.0,
					"account_object_name": "KH00009",
					"account_object_code": "KH00009",
					"stock_name": "Kho hàng hóa",
					"stock_code": "KHO_HH",
					"sort_order": 1,
					"amount_oc": 20000.0,
					"amount": 20000.0,
					"discount_rate": 0.0,
					"discount_amount_oc": 0.0,
					"discount_amount": 0.0,
					"vat_rate": 10.0,
					"vat_amount_oc": 2000.0,
					"vat_amount": 2000.0,
					"description": "VT000009_Q10",
					"debit_account": "131",
					"credit_account": "5111"
				}
			]
		}
	]
}
```

### Chứng từ › Chuyển kho — Đẩy yêu
 cầu sinh chứng từ Chuyển kho

`POST /amiskt/v1/save`  (item=postamisktv1save)

API đẩy yêu cầu sinh chứng từ Chuyển kho (voucher_type = 9) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Chuyển kho.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Chuyển kho). Chi tiết xem cấu trúc voucher — Chuyển kho _vd: Xem cấu trúc voucher — Chuyển kho_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Chuyển kho (in_transfer)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int? | x | 9 |
| detail | List | x | Chi tiết chứng từ |
| org_refid | Guid? | x | ID chứng từ gốc |
| org_reftype | Int? | | Loại chứng từ gốc |
| org_reftype_name | String | | Tên chứng từ gốc |
| org_refno | String | | Số chứng từ gốc |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | x | Mã đối tượng |
| account_object_name | String | | Tên đối tượng |
| branch_id | Guid? | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| company_tax_code | String | | Mã số thuế |
| contract_code | String | x | Hợp đồng kinh tế/ lệnh điều động (bắt buộc đối với xuất chuyển kho kiêm vận chuyển nội bộ) |
| contract_date | DateTime? | x | Ngày hợp đồng/ điều động (bắt buộc đối với xuất kho gửi bán đại lý) |
| contract_owner | String | | Hợp đồng/ lệnh điều động của |
| in_reforder | DateTime? | | Ngày hạch toán |
| inventory_posted_date | DateTime? | | Ngày ghi sổ kho |
| inv_no | String | | Số hoá đơn |
| inv_series | String | | Ký hiệu hoá đơn |
| inv_template_no | String | | Mẫu số |
| inv_type_in | Int? | | Loại hoá đơn 0: Nhập tay 1: GTGT 2: Bán hàng 3: PXK kiêm vận chuyển nội bộ 4: PXK gửi bán hàng đại lý 5: Hoá đơn xuất khẩu 6: Hoá đơn bán hàng (dành cho tổ chức, cá nhân trong khu phi thuế quan) |
| is_attach_list | Bool? | | In kèm bảng kê |
| is_branch_issued | Bool? | | Hoá đơn cấp bởi chi nhánh |
| is_invoice_replace | Bool? | | Là hoá đơn thay thế |
| is_posted_finance | Bool? | | Trạng thái ghi sổ tài chính |
| is_posted_inventory_book_finance | Bool? | | Trạng thái ghi sổ thủ kho (sổ tài chính) |
| journal_memo | String | | Với đại lý/ về việc/ Diễn giải |
| posted_date | DateTime? | x | Ngày hạch toán |
| refdate | DateTime? | x | Ngày chứng từ |
| refno_finance | String | | Số chứng từ sổ tài chính |
| reforder | Long? | | Số thứ tự nhập chứng từ |
| reftype | Int? | x | Loại chứng từ 2030: Xuất kho kiêm vận chuyển nội bộ 2031: Xuất kho gửi bán đại lý 2032: Xuất chuyển kho nội bộ |
| reftype_name | String | | Tên loại chứng từ |
| transport | String | x | Phương tiện vận chuyển |
| transport_contract_code | String | x | Hợp đồng vận chuyển (bắt buộc đối với xuất kho gửi bán đại lý) |
| transporter_id | Guid? | x | ID người vận chuyển (bắt buộc đối với xuất kho gửi bán đại lý) |
| transporter_name | String | x | Tên người vận chuyển (bắt buộc đối với xuất kho gửi bán đại lý) |
| transporter_code | String | x | Mã người vận chuyển (bắt buộc đối với xuất kho gửi bán đại lý) |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả in_transfer_detail |

**Thông tin khác - in_transfer**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| common_inventory_name | string | | |
| created_by | string | | |
| created_date | DateTime? | | |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| is_posted_inventory_book_management | bool? | | Trạng thái ghi sổ thủ kho (Sổ quản trị) |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| modified_by | string | | |
| modified_date | DateTime? | | |
| refid | Guid? | | PK |
| refno_management | string | | Số chứng từ Sổ quản trị |
| total_amount_finance | decimal | | Tổng thành tiền Sổ tài chính |
| total_amount_management | decimal | | Tổng thành tiền Sổ quản trị |

**Mô tả thông tin in_transfer_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| amount_finance | Decimal | | Tiền vốn Sổ tài chính |
| amount_management | Decimal | | Tiền vốn Sổ quản trị |
| credit_account | String | x | TK Có |
| debit_account | String | x | TK Nợ |
| description | String | x | Diễn giải/ tên hàng |
| exchange_rate_operator | String | x | Toán tử quy đổi *=nhân; / =chia (mặc định k truyền là nhân) |
| from_stock_code | String | x | Mã kho xuất |
| from_stock_id | Guid? | x | ID kho xuất (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| from_stock_name | String | x | Tên kho xuất |
| is_description | Bool? | | Là dòng diễn giải |
| inventory_item_code | String | x | Mã vật tư/hàng hóa (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) |
| inventory_item_id | Guid? | x | ID hàng hoá dịch vụ - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_name | String | x | Tên vật tư/hàng hóa |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| inventory_resale_type_id | Int? | x | Hàng hóa giữ hộ/ bán hộ |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính |
| main_unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị tính chính |
| main_unit_price_finance | Decimal | | Đơn giá theo đơn vị chính (Sổ tài chính) |
| quantity | Decimal | x | Số lượng |
| sale_amount | Decimal | | Thành tiền bán (Xuất kho gửi bán đại lý) |
| sale_price | Decimal | | Đơn giá bán (Xuất kho gửi bán đại lý) |
| sort_order | Int? | x | Thứ tự sắp xếp các dòng chi tiết |
| to_stock_id | Guid? | x | ID kho chuyển đến (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| to_stock_code | String | x | Mã kho chuyển đến |
| to_stock_name | String | x | Tên kho chuyển đến |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price_finance | Decimal | | Đơn giá vốn Sổ tài chính |
| lot_no | String | | Số lô |
| expiry_date | DateTime? | | Hạn dùng |

**Thông tin khác - in_transfer_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối. |
| confronting_ref_detail_id | Guid? | | |
| confronting_refid | Guid? | | |
| confronting_refno_finance | string | | Số chứng từ đối trừ |
| confronting_refno_management | string | | Số chứng từ đối trừ |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| expense_item_code | string | | Mã KMCP - Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| in_inward_no | string | | |
| inventory_resale_type_id | int? | | |
| job_code | string | | Mã ĐT TPCP |
| job_id | Guid? | | Đối tượng tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| pu_contract_code | string | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trích yếu hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_voucher_or_inward_refid | Guid? | | |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK |
| un_resonable_cost | bool? | | |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "detail": [
            {
              "unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "sort_order": 1,
              "quantity": 200,
              "sale_price": 14000,
              "sale_amount": 2800000,
              "unit_price_finance": 0,
              "amount_finance": 0,
              "unit_price_management": 0,
              "amount_management": 0,
              "description": "nxson_hàng hóa 01",
              "debit_account": "151",
              "credit_account": "151",
              "exchange_rate_operator": "*",
              "inventory_resale_type_id": 0,
              "inventory_item_code": "VT00001",
              "inventory_item_name": "nxson_hàng hóa 01",
              "unit_name": "Bao",
              "from_stock_code": "KHO01",
              "from_stock_name": "nxson tên kho",
              "to_stock_code": "KHO01",
              "to_stock_name": "nxson tên kho thêm mới",
              "stock_out_address": "địa chỉ kho",
              "stock_in_address": "địa chỉ kho 2"
            },
            {
              "sort_order": 2,
              "description": "dòng này là ghi chú",
              "is_description": true,
              "value": "dòng này là ghi chú"
            }
          ],
          "voucher_type": 9,
          "org_refid": "44b4e290-e244-4963-aff9-9ef0c4935001",
          "org_refno": "CK00011",
          "org_reftype": 2031,
          "org_reftype_name": "Chuyển kho 1",
          "branch_id": "{{branch_id}}",
          "account_object_code": "KH00001",
          "refdate": "{{currentDate}}",
          "posted_date": "{{currentDate}}",
          "contract_date": "{{currentDate}}",
          "in_reforder": "{{currentDate}}",
          "total_amount_finance": 40000,
          "total_amount_management": 40000,
          "contract_code": "lenhdieudongso",
          "account_object_name": "nxson - tên khách hàng - tên đơn vị nhận",
          "contract_owner": "của lệnh điều động",
          "journal_memo": "về việc điều động",
          "company_tax_code": "0101243150-200",
          "transporter_name": "Nguyễn Xuân Sơn - tên người vận chuyển",
          "transporter_code": "NV000007",
          "transport_contract_code": "hdvc001",
          "transport": "Ô tô",
          "reftype": 2030,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn"
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Kiểm kê kho — Đẩy yêu cầu sinh chứng từ Kiểm kê kho

`POST /amiskt/v1/save`  (item=postamisktv1save6)

API đẩy yêu cầu sinh chứng từ Kiểm kê kho (voucher_type = 19) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Kiểm kê kho.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Kiểm kê kho). Chi tiết xem cấu trúc voucher — Kiểm kê kho _vd: Xem cấu trúc voucher — Kiểm kê kho_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Kiểm kê kho (in_audit)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 19 |
| detail | List | x | Chi tiết chứng từ |
| org_refid | Guid? | x | ID chứng từ gốc |
| org_reftype | Int? | | Reftype của chứng từ gốc |
| org_reftype_name | String | | Tên chứng từ gốc |
| org_refno | String | | Số chứng từ gốc |
| audit_date | DateTime? | x | Kiểm kê đến ngày |
| branch_id | Guid? | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| is_executed | Bool? | | Đã xử lý chênh lệch |
| is_quantity_audit | Bool? | | Kiểm kê phẩm chất |
| is_value_audit | Bool? | | Kiểm kê giá trị |
| journal_memo | String | | Mục đích |
| refdate | DateTime? | x | Ngày chứng từ |
| refno | String | | Số chứng từ |
| reforder | Long? | | Số thứ tự |
| ref_time | DateTime? | x | Giờ |
| reftype | Int? | x | Loại chứng từ 2060: Kiểm kê kho |
| stock_code | String | x | Mã kho |
| stock_id | Guid? | x | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| stock_name | String | x | Tên kho |
| sumary | String | | Kết luận |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | | Xem mô tả in_audit_detail |

**Thông tin khác - in_audit**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| aattachment_id_list | string | | |
| audit_member | string | | Thành viên tham gia kiểm kê: full_name;position;representative (họ và tên, chức vụ, đại diện) |
| created_by | string | | |
| created_date | DateTime? | | |
| display_on_book | int? | | 0 = Kiểm kê trên Sổ tài chính; 1 = Kiểm kê trên Sổ quản trị |
| in_inward_refid | Guid? | | Số chứng từ nhập sinh ra do kiểm kê |
| in_outward_refid | Guid? | | Số chứng từ xuất sinh ra do kiểm kê |
| is_quality_audit | bool? | | Kiểm kê phẩm chất |
| modified_by | string | | |
| modified_date | DateTime? | | |
| refid | Guid? | | FK |

**Mô tả thông tin in_audit_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| amount_audit | Decimal | x | Thành tiền kiểm kê |
| amount_on_book | Decimal | x | Thành tiền trên sổ kế toán |
| diff_amount | Decimal | x | Số tiền chênh lệch |
| diff_quantity | Decimal | x | Số lượng chênh lệch |
| execute_action | Int? | | 0: không xử lý 1: nhập kho 2: xuất kho |
| good_quantity | Decimal | x | Số lượng còn tốt 100% |
| include_serial_not_in_stock | Bool? | | Bao gồm cả hàng hoá không trong kho |
| inventory_item_code | String | x | Mã vật tư/hàng hóa |
| inventory_item_id | String | x | ID hàng hoá dịch vụ - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_name | String | x | Tên vật tư/hàng hóa |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| lost_quantity | Decimal | x | Số lượng mất phẩm chất |
| low_quantity | Decimal | x | Số lượng kém phẩm chất |
| quantity_audit | Decimal | x | Số lượng kiểm kê |
| quantity_on_book | Decimal | x | Số lượng trên sổ kế toán (gọi api lấy tồn kho để truyền số lượng chính xác) |
| sort_order | Int? | x | Số thứ tự dòng |
| stock_code | String | x | Mã kho |
| stock_id | Guid? | x | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| stock_name | String | x | Tên kho |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price | Decimal | x | Đơn giá |

**Thông tin khác - in_audit_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| expiry_date | DateTime? | | Hạn sử dụng |
| lot_no | string | | |
| serial_number1 | string | | |
| serial_number2 | string | | |
| serial_number3 | string | | |
| serial_number4 | string | | |
| serial_number5 | string | | |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "detail": [
            {
              "inventory_item_id": "5ca6dbf1-218a-4172-b6ff-f6e6ac2d13c1",
              "unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "stock_id": "f86fded4-de72-4d97-bee5-057eea6feae2",
              "execute_action": 2,
              "sort_order": 1,
              "include_serial_not_in_stock": false,
              "unit_price": 0,
              "quantity_on_book": 5,
              "amount_on_book": 510200,
              "quantity_audit": 4,
              "amount_audit": 408160,
              "diff_quantity": -1,
              "diff_amount": -102040,
              "good_quantity": 4,
              "low_quantity": 1,
              "lost_quantity": 1,
              "inventory_item_code": "nxson_hh001",
              "unit_name": "Bao",
              "inventory_item_name": "nxson_tên hàng hóa",
              "stock_code": "nxson_makho",
              "inventory_account": "1561",
              "exchange_rate_operator": "*",
              "main_convert_rate": 1,
              "stock_name": "nxson tên kho"
            }
          ],
          "voucher_type": 19,
          "org_refid": "6c00a25d-9a94-4294-b586-af0d8e03e8d3",
          "org_refno": "KKK1213137",
          "org_reftype": 2060,
          "org_reftype_name": "Phiếu kiểm kê 2",
          "refid": "2f698133-f093-44f2-a8a5-18ca70bf37e8",
          "branch_id": "b8868580-c5d7-49c2-993d-15824b3083f6",
          "reftype": 2060,
          "audit_type": 0,
          "refdate": "{{currentDate}}",
          "ref_time": "{{currentDate}}",
          "audit_date": "{{currentDate}}",
          "is_value_audit": true,
          "is_quality_audit": false,
          "is_executed": false,
          "refno": "KKK00001",
          "journal_memo": "Kiểm kê vật tư hàng hóa định kỳ",
          "summary": "kết luận",
          "stock_name": "Tất cả",
          "stock_name_en": "All",
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn"
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Xuất kho — Đẩy yêu cầu sinh chứng từ Xuất kho

`POST /amiskt/v1/save`  (item=postamisktv1save4)

API đẩy yêu cầu sinh chứng từ Xuất kho (voucher_type = 8) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Xuất kho.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Xuất kho). Chi tiết xem cấu trúc voucher - Xuất kho _vd: Xem cấu trúc voucher - Xuất kho_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Xuất kho (in_outward)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int? | x | 8 |
| org_refid | Guid? | x | Id của chứng từ (mã định danh duy nhất). |
| org_reftype | Int? | | Loại chứng từ kế toán |
| org_refno | String | | Số chứng từ trên dữ liệu gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| reforder | long? | | Số thứ tự nhập chứng từ |
| reftype | Int? | x | Loại chứng từ 2020: Xuất kho bán hàng 2021: Xuất hàng cho chi nhánh khác 2022: Xuất kho khác 2023: Xuất kho sản xuất 2024: Xuất kho lắp ráp 2025: Xuất kho tháo dỡ 2026: Xuất kho từ kiểm kê 2027: Xuất kho từ kiểm kê (Có điều chỉnh giá trị) 2030: Xuất kho kiêm vận chuyển nội bộ 2031: Xuất kho gửi bán đại lý 2032: Xuất chuyển kho nội bộ |
| reftype_name | String | | Tên loại chứng từ |
| account_object_address | String | | Địa chỉ/ Bộ phận |
| account_object_code | String | x | Mã đối tượng |
| account_object_id | Guid? | x | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | x | Tên đối tượng |
| account_object_tax_code | String | | Mã số thuế |
| branch_id | Guid? | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| contact_name | String | | Tên người nhận/ Bộ phận/ Của |
| contract_code | String | | Hợp đồng số |
| employee_code | String | | Tên nhân viên |
| employee_id | Guid? | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) - có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Mã nhân viên |
| from_stock_id | Guid? | | ID kho xuất (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| in_reforder | DateTime? | x | Ngày hạch toán |
| inventory_posted_date | DateTime? | | Ngày ghi sổ kho |
| is_branch_issued | Bool? | | Hóa đơn được cấp bởi chi nhánh |
| is_invoice_replace | Bool? | | Là hóa đơn thay thế |
| is_sale_with_outward | Bool? | | Bán hàng kiêm phiếu xuất kho |
| journal_memo | String | | Lý do xuất/ Về việc |
| created_by | String | | Người tạo |
| created_date | DateTime? | | Thời gian tạo |
| modified_by | String | | Người sửa |
| modified_date | DateTime? | | Thời gian sửa |
| order_date | DateTime? | | Ngày lệnh điều động |
| order_no | String | | Lệnh điều động số |
| posted_date | DateTime? | x | Ngày hạch toán |
| refdate | DateTime? | x | Ngày chứng từ |
| revenue_status | Int? | | Tình trạng ghi nhận doanh thu. 0: Chưa lập 1: Đã lập |
| shipping_address | String | | Địa điểm giao |
| to_stock_id | Guid? | | ID kho nhập (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| total_amount_finance | Decimal | | Tổng thành tiền Sổ tài chính |
| total_amount_management | Decimal | | Tổng thành tiền Sổ quản trị |
| transport | String | | Phương tiện vận chuyển |
| transporter_id | Guid? | | Người vận chuyển (danh mục nhân viên) |
| transporter_name | String | | Tên người vận chuyển |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | x | Xem mô tả in_outward_detail |

**Thông tin khác - in_outward**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| assembly_refid | Guid? | | |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| display_on_book | int? | | Xác định chứng từ được ghi vào sổ nào (0 = Sổ tài chính; 1 = Sổ quản trị; 2 = Cả hai) |
| document_included | string | | Tài liệu kèm theo |
| inv_no | string | | Số chứng từ (Xuất hàng cho các đơn vị hạch toán phụ thuộc) |
| inv_series | string | | Ký hiệu hóa đơn |
| inv_template_no | string | | Mẫu số HĐ |
| inv_type_id | int? | | Loại hóa đơn: 0 = Nhập tay; 1 = Hóa đơn giá trị gia tăng; 2 = Hóa đơn bán hàng; 3 = Phiếu xuất kho kiêm vận chuyển hàng hóa nội bộ; 4 = Phiếu xuất kho gửi bán hàng đại lý; 5 = Hóa đơn xuất khẩu; 6 = Hóa đơn bán hàng dành cho tổ chức, cá nhân trong khu phi thuế quan |
| is_posted_finance | bool? | | Trạng thái ghi sổ Sổ tài chính |
| is_posted_inventory_book_finance | bool? | | Trạng thái ghi sổ thủ kho (Sổ tài chính) |
| is_posted_inventory_book_management | bool? | | Trạng thái ghi sổ thủ kho (Sổ quản trị) |
| is_posted_management | bool? | | Trạng thái ghi sổ Sổ quản trị |
| is_sale_with_outward | bool? | | |
| organization_code | string | | Xuất đến chi nhánh - Mã chi nhánh |
| organization_id | Guid? | | Xuất đến chi nhánh - ID chi nhánh |
| organization_name | string | | Xuất đến chi nhánh - Tên chi nhánh |

**Mô tả thông tin in_outward_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_object_id | Guid? | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_code | String | | Mã đối tượng |
| account_object_name | String | | Tên đối tượng |
| contact_name | String | | Tên người nhận/ Bộ phận/ Của |
| amount_finance | Decimal | | Số tiền trên sổ tài chính/ Tiền vốn |
| amount_management | Decimal | | Số tiền trên sổ quản trị/ Tiền vốn |
| credit_account | String | x | Tài khoản Có |
| debit_account | String | x | Tài khoản Nợ |
| description | String | x | Diễn giải |
| exchange_rate_operator | String | x | Toán tử quy đổi *=nhân; / =chia (mặc định k truyền là nhân) |
| is_description | Bool? | | Là dòng diễn giải |
| inventory_item_code | String | x | Mã vật tư |
| inventory_item_id | Guid? | x | Mã hàng/ Mã vật tư (nếu Thông tin is_description = false thì không được bỏ trống Thông tin này) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_name | String | x | Tên vật tư |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| inventory_resale_type_id | Int? | x | Hàng hóa ký gửi, bán hộ 1: Hàng hóa giữ hộ, gia công 2: Hàng hóa bán hộ, ký gửi |
| is_promotion | Bool? | | Là hàng khuyến mại |
| is_un_update_outward_price | Bool? | | Ko cập nhật giá xuất (Là hàng nhận bán Đại lý/ Ủy thác XK) |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính |
| main_unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị tính chính |
| main_unit_price_finance | Decimal | | Đơn giá theo đơn vị chính (Sổ tài chính) |
| quantity | Decimal | x | Số lượng |
| sale_amount | Decimal | | Thành tiền |
| sale_price | Decimal | | Đơn giá bán |
| sort_order | Int? | x | Thứ tự sắp xếp các dòng chi tiết |
| stock_code | String | x | Mã kho |
| stock_id | Guid? | x | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| stock_name | String | x | Tên kho |
| unit_id | Guid? | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính chính |
| unit_price_finance | Decimal | | Đơn giá Sổ tài chỉnh/ Đơn giá vốn |
| lot_no | String | | Số lô |
| expiry_date | DateTime? | | Hạn dùng |

**Thông tin khác - in_outward_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| assembly_disassembly_detail_id | Guid? | | |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| confronting_ref_detail_id | Guid? | | RefDetailID của chứng từ Nhập đối trừ (dùng cho PP đích danh) |
| confronting_refid | Guid? | | RefID của chứng từ Nhập đối trừ (dùng cho PP đích danh) |
| confronting_refno_finance | string | | Số chứng từ đối trừ |
| confronting_refno_management | string | | Số chứng từ đối trừ |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_detail_id | Guid? | | Chi tiết dòng hàng trên Hợp đồng bán - không nhận qua API, chương trình tự gán khi ghép mã hàng (chỉ áp dụng reftype = 2020 Xuất kho bán hàng) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| expense_item_code | string | | Mã KMCP - Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục CP - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| expiry_date | DateTime? | | Hạn sử dụng |
| in_assembly_ref_detail_id | Guid? | | |
| in_assembly_refid | Guid? | | |
| in_transfer_ref_detail_id | Guid? | | ID của dòng detail chứng từ chuyển kho |
| in_transfer_refid | Guid? | | ID của chứng từ chuyển kho |
| job_code | string | | Mã ĐT TPCP |
| job_id | Guid? | | Công việc (sản xuất sản phẩm, công trình, dự án, ...) - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| order_code | string | | Mã đơn hàng (bán hàng) - Thông tin chưa hỗ trợ kết nối |
| order_id | Guid? | | Id Đơn hàng - Thông tin chưa hỗ trợ kết nối |
| organization_unit_code | string | | Mã phòng ban - Thông tin chưa hỗ trợ kết nối |
| organization_unit_id | Guid? | | Đơn vị - Thông tin chưa hỗ trợ kết nối |
| organization_unit_name | string | | Thông tin chưa hỗ trợ kết nối |
| production_id | Guid? | | ID thành phẩm |
| production_order_refid | Guid? | | RefID của lệnh sản xuất |
| project_work_code | string | | Mã công trình - Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/Dự án - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| pu_contract_code | string | | Mã hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Trích yếu hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_voucher_ref_detail_id | Guid? | | ID chi tiết của chứng từ mua hàng |
| pu_voucher_refid | Guid? | | ID của chứng từ mua hàng |
| ref_detail_id | Guid? | | PK |
| refid | Guid? | | FK |
| sa_order_ref_detail_id | Guid? | | |
| sa_voucher_ref_detail_id | Guid? | | ID chi tiết của chứng từ bán hàng (trong trường hợp lập từ chứng từ bán hàng) |
| sa_voucher_refid | Guid? | | Id của chứng từ bán hàng (trong trường hợp lập phiếu xuất từ bán hàng) |
| un_resonable_cost | bool? | | Chi phí không hợp lý |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "detail": [
            {
              "unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "main_unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "sort_order": 1,
              "quantity": 2,
              "unit_price_finance": 260000,
              "amount_finance": 780000,
              "description": "nxson_hàng hóa 03",
              "debit_account": "632",
              "credit_account": "151",
              "exchange_rate_operator": "*",
              "inventory_item_code": "VT00001",
              "unit_name": "Bao",
              "stock_code": "KHO01",
              "main_unit_name": "Bao",
              "inventory_item_name": "nxson_hàng hóa 03",
              "stock_name": "nxson tên kho",
              "inventory_item_type": 0
            }
          ],
          "voucher_type": 8,
          "org_refid": "0000000090",
          "org_refno": "0000000090",
          "org_reftype_name": "Phiếu xuất kho",
          "refno": "XK00008",
          "branch_id": "{{branch_id}}",
          "refdate": "{{currentDate}}",
          "posted_date": "{{currentDate}}",
          "in_reforder": "{{currentDate}}",
          "is_posted_finance": false,
          "refno_finance": "XK00004",
          "account_object_name": "nxson - tên khách hàng",
          "account_object_address": "nxson - địa chỉ khách hàng",
          "contact_name": "người nhận",
          "journal_memo": "lý do xuất",
          "document_included": "2",
          "reftype": 2022,
          "reftype_name": "Xuất kho khác",
          "account_object_code": "KH00001",
          "unit_price_method": 1,
          "exchange_rate": 1,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn"
        }
      ],
      "dictionary": []
    }
```

### Chứng từ › Nhập kho — Đẩy yêu cầu sinh chứng từ Nhập kho

`POST /amiskt/v1/save`  (item=postamisktv1save10)

API đẩy yêu cầu sinh chứng từ Nhập kho (voucher_type = 7) từ dữ liệu ERP lên AMIS Kế toán. Hoạt động theo luồng bất đồng bộ: hệ thống ghi nhận yêu cầu vào hàng đợi, xử lý và trả kết quả về callback.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenGiới hạn: tối đa 500 dòng/chứng từ.
Request body: chỉ gồm org_company_code, voucher (object[]). Cấu trúc chi tiết của voucher xem mục Cấu trúc voucher — Nhập kho.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu sinh chứng từ (Nhập kho). Chi tiết Xem cấu trúc voucher - Nhập kho. _vd: Xem cấu trúc voucher - Nhập kho_

**Response**

- `Success` (bool) **bắt buộc** — true = đã ghi nhận yêu cầu
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `Data` (string)  — Thông báo ghi nhận: Hệ thống đã ghi nhận yêu cầu đồng bộ vào  hàng đợi. Kết quả xử lý trả về qua callback.

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Cấu trúc voucher — Nhập kho (in_inward)**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| voucher_type | Int | x | 7 |
| org_refid | Guid | x | Id của chứng từ (mã định danh duy nhất). |
| org_reftype | Int | | Loại chứng từ kế toan gốc |
| org_refno | String | x | Số chứng từ trên dữ liệu gốc |
| org_reftype_name | String | | Tên loại chứng từ trên dữ liệu gốc |
| reftype | Int | x | Loại chứng từ 2010: Nhập kho thành phẩm sản xuất 2011: Nhập kho thành phẩm lắp ráp 2012: Nhập kho thành phẩm tháo dỡ 2013: Nhập kho từ hàng bán trả lại 2014: Nhập kho khác 2015: Nhập kho từ kiểm kê 2016: Nhập kho từ kiểm kê (Có điều chỉnh giá trị) 2017: Nhập kho hàng nhận gia công |
| reftype_name | String | | Tên loại chứng từ |
| refdate | DateTime | x | Ngày phiếu nhập |
| posted_date | DateTime | x | Ngày hạch toán |
| account_object_address | String | | Địa chỉ đối tượng |
| account_object_code | String | x | Mã đối tượng |
| account_object_id | Guid | x | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | x | Tên đối tượng |
| branch_id | Guid | x | Mã chi nhánh (lấy ở API get_dictionary với data_type = 6) |
| contact_name | String | | Người giao hàng |
| currency_id | String | | Loại tiền tệ |
| employee_id | Guid | | Id Nhân viên (lấy ở API get_dictionary với data_type = 1 (is_employee = true)) có thể chỉ sử dụng employee_code cũng có thể mapping được với danh mục |
| employee_name | String | | Mã nhân viên |
| exchange_rate | Decimal | | Tỷ giá |
| in_reforder | DateTime | | Ngày hạch toán |
| inventory_posted_date | DateTime | | Ngày ghi sổ kho |
| is_adjust_value | Bool | | Điều chỉnh giá trị 1: Điều chỉnh giá trị 0: Là không điều chỉnh giá trị |
| is_return_with_inward | Bool | | |
| journal_memo | String | | Diễn giải |
| created_by | String | | Người tạo |
| created_date | DateTime | | Thời gian tạo |
| modified_by | String | | Người sửa |
| modified_date | DateTime | | Thời gian sửa |
| unit_price_method | Int | | Phương thức nhập/ tính đơn giá nhập. 0: Lấy từ giá xuất bán 1: Nhập đơn giá bằng tay |
| total_amount_finance | Decimal | | Tổng tiền theo sổ tài chính |
| total_amount_management | Decimal | | Tổng tiền theo sổ quản trị |
| document_included | String | | Số chứng từ kèm theo |
| is_posted_finance | Bool | x | Đánh dấu ghi sổ tài chính |
| is_posted_management | Bool | x | Đánh dấu ghi sổ quản trị |
| custom_field | string | | Trường mỡ rộng (hỗ trợ từ custom_field1->custom_field10) |
| detail | List | x | Xem mô tả in_inward_detail |

**Thông tin khác - in_inward**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| assembly_refid | Guid? | | |
| attachment_id_list | string | | Bảng lưu trữ mảng các id của attachment_id dưới dạng json |
| is_created_sa_return_last_year | bool? | | Đã lập bán trả lại năm trước |
| is_posted_inventory_book_finance | bool? | | Trạng thái ghi sổ thủ kho (Sổ tài chính) |
| is_posted_inventory_book_management | bool? | | Trạng thái ghi sổ thủ kho (Sổ quản trị) |
| outward_dependent_refid | Guid? | | ID của chứng từ xuất kho của chi nhánh khác |
| sa_return_refid | Guid? | | RefID của chứng từ Bán trả lại |

**Mô tả thông tin in_inward_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| account_name | String | | Tên tài khoản |
| account_object_code | String | | Mã đối tượng |
| account_object_id | Guid | | ID đối tượng (lấy ở API get_dictionary với data_type = 1) - có thể chỉ sử dụng account_object_code cũng có thể mapping được với danh mục |
| account_object_name | String | | Tên đối tượng |
| credit_account | String | x | Tài khoản Có |
| debit_account | String | x | Tài khoản Nợ |
| description | String | | Diễn giải/ Tên hàng |
| exchange_rate_operator | String | x | Toán tử quy đổi [*, / ] (nhân/ chia, mặc định là nhân) |
| is_description | Bool | x | Đánh dấu là dòng diễn giải |
| inventory_item_code | String | x | Mã vật tư |
| inventory_item_id | Guid | x | Mã hàng/ Mã vật tư (Yêu cầu bắt buộc nếu Thông tin is_description = false) - có thể chỉ cần dùng inventory_item_code cũng có thể mapping với danh mục (lấy ở API get_dictionary với data_type = 2) |
| inventory_item_name | String | x | Tên hàng/ tên vật tư |
| inventory_item_type | Int | x | Loại hàng hoá dịch vụ 0: Là vật tư hàng hoá 1: Là thành phẩm 2: Là dịch vụ 3: Là nguyên vật liệu |
| inventory_resale_type_id | Int | x | Hàng hóa giữ hộ/ bán hộ |
| is_promotion | Bool | | Là hàng khuyến mại |
| main_convert_rate | Decimal | x | Tỷ lệ chuyển đổi ra đơn vị chính |
| main_quantity | Decimal | x | Số lượng theo đơn vị chính |
| main_unit_id | Guid | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| main_unit_name | String | x | Tên đơn vị tính chính |
| quantity | Decimal | x | Số lượng |
| sort_order | Int | | Thứ tự sắp xếp các dòng chi tiết |
| stock_code | String | x | Mã kho |
| stock_id | Guid | x | ID kho (lấy ở API get_dictionary với data_type = 3) - có thể chỉ cần dùng stock_code cũng có thể mapping với danh mục |
| stock_name | String | x | Tên kho |
| unit_id | Guid | x | ID đơn vị tính (lấy ở API get_dictionary với data_type = 4) - Có thể chỉ cần dùng unit_name cũng có thể mapping với danh mục |
| unit_name | String | x | Tên đơn vị tính |
| unit_price_finance | Decimal | | Đơn giá (Sổ tài chính) |
| lot_no | String | | Số lô |
| expiry_date | DateTime? | | Hạn dùng |
| unit_price_finance | Decimal | | Đơn giá (Sổ tài chính) |
| unit_price_management | Decimal | | Đơn giá (Sổ quản trị) |
| amount_finance | Decimal | | Thành tiền |
| amount_finance_oc | Decimal | | Thành tiền (Sổ tài chính) |
| amount_management_oc | Decimal | | Thành tiền (Sổ quản trị) |
| main_unit_price_finance | Decimal | | Đơn giá theo đơn vị tính chính (Sổ tài chính) |
| main_unit_price_management | Decimal | | Đơn giá theo đơn vị tính chính (Sổ quản trị) |

**Thông tin khác - in_inward_detail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| assembly_disassembly_detail_id | Guid? | | |
| budget_item_code | string | | Mã mục thu/chi |
| budget_item_id | Guid? | | ID mục thu/chi |
| budget_item_name | string | | Tên mục thu/chi - Thông tin chưa hỗ trợ kết nối |
| confronting_ref_detail_id | Guid? | | |
| confronting_refid | Guid? | | |
| confronting_refno_finance | string | | Số chứng từ đối trừ |
| confronting_refno_management | string | | Số chứng từ đối trừ |
| contract_code | string | | Mã/Số Hợp đồng bán (không bắt buộc; trim khoảng trắng hai đầu, so khớp phân biệt chữ hoa/thường; ưu tiên sau contract_id) |
| contract_detail_id | Guid? | | Chi tiết dòng hàng trên Hợp đồng bán - không nhận qua API, chương trình tự gán khi ghép mã hàng (chỉ áp dụng reftype = 2013 Nhập kho từ hàng bán trả lại) |
| contract_id | Guid? | | ID Hợp đồng bán (không bắt buộc; ưu tiên theo ID; chỉ nhận hợp đồng thuộc chi nhánh của chứng từ) |
| contract_sign_date | DateTime? | | Ngày ký của hợp đồng - Thông tin chưa hỗ trợ kết nối |
| contract_subject | string | | Trích yếu hợp đồng - Thông tin chưa hỗ trợ kết nối |
| custom_field | string | | Trường mở rộng (hỗ trợ từ custom_field1 → custom_field10) |
| expense_item_code | string | | Mã KMCP - Thông tin chưa hỗ trợ kết nối |
| expense_item_id | Guid? | | Khoản mục CP - Thông tin chưa hỗ trợ kết nối |
| expense_item_name | string | | Tên khoản mục chi phí - Thông tin chưa hỗ trợ kết nối |
| in_assembly_ref_detail_id | Guid? | | |
| in_assembly_refid | Guid? | | |
| job_code | string | | Mã ÐT TPCP |
| job_id | Guid? | | Đối tượng tập hợp chi phí - Thông tin chưa hỗ trợ kết nối |
| job_name | string | | Tên đối tượng tập hợp chi phí |
| list_item_code | string | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_id | Guid? | | Mã thống kê - Thông tin chưa hỗ trợ kết nối |
| list_item_name | string | | Tên mã thống kê - Thông tin chưa hỗ trợ kết nối |
| outward_ref_detail_id | Guid? | | RefDetailID của phiếu xuất kho (dùng cho Nhập kho từ hàng bán trả lại, lấy từ giá xuất bán) |
| outward_refid | Guid? | | RefID của phiếu xuất kho (dùng cho Nhập kho từ hàng bán trả lại, lấy từ giá xuất bán) |
| outward_refno_finance | string | | Số phiếu xuất |
| outward_refno_management | string | | Số phiếu xuất - Thông tin chưa hỗ trợ kết nối |
| production_id | Guid? | | |
| production_order_refid | Guid? | | RefID của lệnh sản xuất |
| project_work_code | string | | Mã công trình - Thông tin chưa hỗ trợ kết nối |
| project_work_id | Guid? | | Công trình/Dự án - Thông tin chưa hỗ trợ kết nối |
| project_work_name | string | | Tên công trình - Thông tin chưa hỗ trợ kết nối |
| pu_contract_code | string | | Mã hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| pu_contract_id | Guid? | | Thông tin chưa hỗ trợ kết nối |
| pu_contract_subject | string | | Tên hợp đồng mua - Thông tin chưa hỗ trợ kết nối |
| sa_order_ref_detail_id | Guid? | | |
| sa_return_ref_detail_id | Guid? | | ID chi tiết của chứng từ hàng bán trả lại |
| sa_return_refid | Guid? | | ID của chứng từ hàng bán trả lại |
| un_resonable_cost | bool? | | Chi phí không hợp lý |

**Body ví dụ**
```json
{
      "org_company_code": "{{org_company_code}}",
      "voucher": [
        {
          "detail": [
            {
              "unit_id": "31597062-7d39-4b6d-bc65-6fde28dc71f7",
              "sort_order": 1,
              "is_promotion": false,
              "quantity": 1,
              "unit_price_finance": 20000,
              "amount_finance": 20000,
              "amount_finance_oc": 20000,
              "description": "nxson_tên hàng hóa",
              "debit_account": "152",
              "credit_account": "1111",
              "inventory_item_code": "VT00001",
              "inventory_item_name": "Khóa A105 - Khóa hệ bảng trượt SS03",
              "inventory_item_description": "",
              "inventory_item_type": 0,
              "unit_name": "Bao",
              "stock_code": "KHO01",
              "stock_name": "Hưng Yên"
            }
          ],
          "voucher_type": 7,
          "org_refid": "0000000022",
          "org_refno": "0000000022",
          "org_reftype_name": "Phiếu nhập kho",
          "branch_id": "aa7cc812-c271-4a7a-bb01-169a9ffad5a0",
          "refdate": "{{currentDate}}",
          "posted_date": "{{currentDate}}",
          "in_reforder": "{{currentDate}}",
          "exchange_rate": 1,
          "refno_finance": "PN00005",
          "account_object_code": "KH00001",
          "account_object_name": "CÔNG TY TNHH THƯƠNG MẠI VÀ DỊCH VỤ NHẬT THÀNH",
          "account_object_address": "Tổ 7, phường Đức Xuân, thành phố Bắc Kạn, tỉnh Bắc Kạn.",
          "contact_name": "người giao hàng",
          "journal_memo": "diễn giải",
          "document_included": "2",
          "currency_id": "VND",
          "reftype_name": "Nhập kho khác",
          "reftype": 2014,
          "created_date": "{{currentDate}}",
          "created_by": "Nguyễn Xuân Sơn",
          "modified_date": "{{currentDate}}",
          "modified_by": "Nguyễn Xuân Sơn"
        }
      ],
      "dictionary": []
    }
```

## Xóa đề nghị sinh Chứng từ

### Xóa đề nghị sinh Chứng từ — Xóa đề nghị sinh chứng từ

`DELETE /amiskt/v1/delete`  (item=deleteamisktv1delete)

API xóa yêu cầu sinh chứng từ đã đẩy lên AMIS Kế toán (đề nghị sinh chứng từ chưa được lập thành chứng từ kế toán).
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API tokenBody:
- org_company_code — Mã công ty/đơn vị
- voucher — Danh sách yêu cầu cần xóa (ListObjectDelete), mỗi phần tử gồm voucher_type (loại chứng từ muốn xóa) và org_refid (key của chứng từ đã thêm)Lưu ý: Không xóa được yêu cầu đã được lập thành chứng từ kế toán.


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: {org_company_code}_
- `voucher` (object[]) **bắt buộc** — Danh sách yêu cầu cần xóa (List). Mỗi phần tử  gồm voucher_type + org_refid. _vd: Xem BodyExample_
  - `voucher_type` (int) **bắt buộc** — Loại  chứng từ muốn xóa (tham chiếu danh sách voucher_type trong mục Danh sách  loại chứng từ) _vd: 13_
  - `org_refid` (string) **bắt buộc** — Key của  chứng từ đã thêm (org_refid khi đẩy) _vd: b83851c9-4b9e-4b3c-8b1e-0f0b6a1a2b3c_

**Response**

- `Success` (bool) **bắt buộc** — true = xóa thành công
- `ErrorMessage` (string)  — Mô tả lỗi (rỗng = thành công)
- `ErrorCode` (string)  — Mã lỗi (rỗng = thành công)

**Header**

- `ClientID` (string) **bắt buộc** — Client ID được MISA cấp khi đăng ký tích hợp. Bắt buộc cho mọi  API. _vd: ae60ffcb-817e-474c-a4a3-212ca13a7984_
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token _vd: {access_token}_

**Body ví dụ**
```json
{
	"org_company_code": "{org_company_code}",
	"voucher": [
		{
			"voucher_type": 13,
			"org_refid": "b83851c9-4b9e-4b3c-8b1e-0f0b6a1a2b3c"
		}
	]
}
```

## Lấy tồn kho vật tư

### Lấy tồn kho vật tư — Lấy tồn kho vật tư

`POST /amiskt/v1/get_list_inventory_balance`  (item=postamisktv1getlistinventorybalance)

API sử dụng để lấy số lượng tồn của vật tư hàng hóa theo kho từ AMIS kế toán.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string ) **bắt buộc** — Mã công ty/đơn vị _vd: MISA_
- `stock_id` (guid) **bắt buộc** — ID của kho ở amis lấy từ đầu API lấy danh mục kho(trường hợp bỏ trống là lấy số tồn vật tư hàng hóa tất cả các kho)
- `branch_id` (guid) **bắt buộc** — ID của chi nhánh ở amis lấy từ đầu API lấy danh mục cơ cấu tổ chức(trường hợp bỏ trống là lấy công nợ của tất cả chi nhánh)
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua không lấy nữa. _vd: 0_
- `take` (int) **bắt buộc** — Số lượng bản ghi tối đa. Đây là hàm lấy dữ liệu phân trang, bạn có thể lấy nhiều lần cho tới khi kết quả trả về có số lượng nhỏ hơn take (tối đa take: 100) _vd: 100_
- `last_sync_time` (datetime) **bắt buộc** — Thời gian lấy dữ liệu được trả ra của lần lấy dữ liệu trước đó (VD: "2021-12-25 14:15:02"), sẽ nhận được dữ liệu số lượng tồn của vật tư hàng hóa theo kho cần lấy bị thay đổi từ thời gian này đến thời điểm gọi lấy dữ liệu (trường hợp bỏ trống là lấy tất cả số lượng tồn của vật tư hàng hóa theo kho). _vd: 2021-12-25 14:15:02_

**Response**

- `Success` (bool) **bắt buộc** — true - thành công, false - thất bại (xem thông tin chi tiết tại ErrorCode và ErrorMessage).
- `ErrorMessage` (string) **bắt buộc** — Thông tin lỗi chi tiết.
- `Data` (string) **bắt buộc** — Dữ liệu trả về
- `CustomData` (string) **bắt buộc** — Thông tin dữ liệu đi kèm

**Header**

- `ClientID ` (string) **bắt buộc** — ClientID được MISA cấp khi đăng ký tích hợp
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token

**Body ví dụ**
```json
{
	"org_company_code": "congtydemoketnoiact",
	"stock_id": null,
	"branch_id": null,
	"skip": "0",
	"take": "2",
	"last_sync_time": null
}
```

## Lấy tồn kho vật tư đã xóa

### Lấy tồn kho vật tư đã xóa — Lấy số lượng tồn đã xóa

`POST /amiskt/v1/get_list_inventory_balance_delete`  (item=postamisktv1getlistinventorybalancedelete)

API sử dụng để lấy số lượng tồn của vật tư hàng hóa theo kho đã xóa từ AMIS kế toán.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã công ty/đơn vị _vd: MISA_
- `stock_id` (guid) **bắt buộc** — ID của kho ở amis lấy từ đầu API lấy danh mục kho(trường hợp bỏ trống là lấy số tồn vật tư hàng hóa tất cả các kho)
- `branch_id` (guid) **bắt buộc** — ID của chi nhánh ở amis lấy từ đầu API lấy danh mục cơ cấu tổ chức(trường hợp bỏ trống là lấy công nợ của tất cả chi nhánh)
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua không lấy nữa. _vd: 0_
- `take` (int) **bắt buộc** — Số lượng bản ghi tối đa. Đây là hàm lấy dữ liệu phân trang, bạn có thể lấy nhiều lần cho tới khi kết quả trả về có số lượng nhỏ hơn take (tối đa take: 100) _vd: 100_
- `last_sync_time` (datetime) **bắt buộc** — Thời gian lấy dữ liệu được trả ra của lần lấy dữ liệu trước đó (VD: "2021-12-25 14:15:02"), sẽ nhận được dữ liệu số lượng tồn của vật tư hàng hóa theo kho cần lấy bị thay đổi từ thời gian này đến thời điểm gọi lấy dữ liệu (trường hợp bỏ trống là lấy tất cả số lượng tồn của vật tư hàng hóa theo kho). _vd: 2021-12-25 14:15:02_

**Response**

- `Success` (bool) **bắt buộc** — true - thành công, false - thất bại (xem thông tin chi tiết tại ErrorCode và ErrorMessage).
- `ErrorMessage` (string) **bắt buộc** — Thông tin lỗi chi tiết.
- `Data` (string) **bắt buộc** — Dữ liệu trả về
- `CustomData` (string) **bắt buộc** — Thông tin dữ liệu đi kèm

**Header**

- `ClientID ` (string) **bắt buộc** — ClientID được MISA cấp khi đăng ký tích hợp
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token

**Body ví dụ**
```json
{
	"org_company_code": "congtydemoketnoiact",
	"stock_id": null,
	"branch_id": null,
	"skip": "0",
	"take": "2",
	"last_sync_time": null
}
```

## Lấy công nợ phải thu, công nợ phải trả

### Lấy công nợ phải thu, công nợ phải trả — Lấy công nợ phải thu hoặc công nợ phải trả

`POST /amiskt/v1/get_list_acc_obj_debt`  (item=postamisktv1getlistaccobjdebt)

API Sử dụng để lấy công nợ phải thu hoặc công nợ phải trả từ AMIS kế toán.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `org_company_code` (string) **bắt buộc** — Mã khách hàng của phía đối tác (dùng để phân biệt các khách hàng/dữ liệu của đối tác)
- `data_type` (int) **bắt buộc** — Loại công nợ: 0: công nợ phải thu; 1: công nợ phải trả
- `branch_id` (guid) **bắt buộc** — id chi nhánh (trường hợp bỏ trống/null là lấy công nợ của tất cả chi nhánh)
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua không lấy nữa.
- `take` (int) **bắt buộc** — Số lượng bản ghi tối đa. Đây là hàm lấy dữ liệu phân trang, bạn có thể lấy nhiều lần cho tới khi kết quả trả về có số lượng nhỏ hơn take (tối đa take: 100).
- `last_sync_time` (datetime) **bắt buộc** — Thời gian lấy dữ liệu được trả ra của lần lấy dữ liệu trước đó (VD: "2021-12-25 14:15:02"), sẽ nhận được dữ liệu công nợ phải thu, công nợ phải trả cần lấy bị thay đổi từ thời gian này đến thời điểm gọi lấy dữ liệu (trường hợp bỏ trống là lấy tất cả công nợ phải thu, công nợ phải trả).

**Response**

- `Success` (string ) **bắt buộc** — true - thành công, false - thất bại (xem thông tin chi tiết tại ErrorCode và ErrorMessage).
- `ErrorCode` (string) **bắt buộc** — Mã lỗi.
- `ErrorMessage` (string) **bắt buộc** — Thông tin lỗi chi tiết.
- `Data` (object) **bắt buộc** — Dữ liệu trả về (Xem mô tả chi tiết Data)
- `CustomData` (object) **bắt buộc** — Thông tin dữ liệu đi kèm

**Header**

- `ClientID ` (string) **bắt buộc** — ClientID được MISA cấp khi đăng ký tích hợp
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token

**Chi tiết Data**

| Tên trường | Mô tả |
| account_object_id | ID đối tượng |
| account_object_code | Mã đối tượng |
| account_object_name | Tên đối tượng |
| organization_unit_id | ID chi nhánh, đơn vị |
| organization_unit_code | Mã chi nhánh, đơn vị |
| organization_unit_name | Tên chi nhánh, đơn vị |
| debt_amount | Số tiền công nợ |
| invoice_debt_amount | Số tiền công nợ theo hóa đơn |

**Body ví dụ**
```json
{
  "org_company_code": "congtydemoketnoiact",
  "data_type": "1",
  "branch_id": null,
  "skip": "0",
  "take": "20",
  "last_sync_time": null
}
```

## Lấy danh mục đã xóa

### Lấy danh mục đã xóa — Hàm lấy danh mục đã xóa

`POST /amiskt/v1/get_dictionary_delete`  (item=postamisktv1getdictionarydelete)

API sử dụng để lấy danh mục đã xóa từ AMIS kế toán.
Headers bắt buộc:
ClientID — ClientID được MISA cấp khi đăng ký tích hợp
X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `data_type` (int) **bắt buộc** — Loại danh mục cần lấy (Xem danh sách các loại danh mục)
- `branch_id` (guid) **bắt buộc** — id chi nhánh (trường hợp bỏ trống là lấy của tất cả chi nhánh).
- `skip` (int) **bắt buộc** — Số lượng bản ghi bỏ qua không lấy nữa.
- `take` (int) **bắt buộc** — Số lượng bản ghi tối đa. Đây là hàm lấy dữ liệu phân trang, bạn có thể lấy nhiều lần cho tới khi kết quả trả về có số lượng nhỏ hơn take (tối đa take: 100).
- `last_sync_time` (datetime) **bắt buộc** — Thời gian lấy dữ liệu(VD: "2021-12-25 14:15:02"), sẽ nhận được dữ liệu danh mục cần lấy bị xóa từ thời gian này đến thời điểm gọi lấy dữ liệu (trường hợp bỏ trống là lấy tất cả danh mục đã xóa)

**Response**

- `Success` (string)  — true - thành công, false - thất bại
- `ErrorCode` (string)  — Mã lỗi
- `ErrorMessage` (string)  — Thông tin chi tiết lỗi
- `Data` (Object)  — Dữ liệu danh mục đã xóa trả về theo data_type - xem SyncDeletedDI
- `CustomData` (Object)  — Thông tin dữ liệu đi kèm

**Header**

- `ClientID ` (string) **bắt buộc** — ClientID được MISA cấp khi đăng ký tích hợp
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token

**Danh sách các loại danh mục**

0 - Chưa xác định.
1 - Đối tượng.
2 - Vật tư. 
3 - Kho.
4 - Đơn vị tính. 
5 - Danh mục hệ thống tài khoản. 
6 - Tất cả cơ cấu tổ chức đang hoạt động. 
8 - Danh mục tài khoản ngân hàng. 
11 - Danh mục điều khoản thanh toán. 
12 - Danh mục ngân hàng.

**SyncDeletedDI**

syncdeleteddi_id: id của bản ghi(PK),
id: id của danh mục bị xóa,
type: Loại danh mục,
branch_id: chi nhánh của danh mục,
delete_date: thời gian bị xóa,
data: thông tin của danh mục(hiện tại đang trả thêm mã, tên, chi nhánh)

**Body ví dụ**
```json
{
  "data_type": 3,
  "branch_id": null,
  "skip": 0,
  "take": 2,
  "last_sync_time": null
}
```

## Lấy thông tin công ty

### Lấy thông tin công ty — Lấy thông tin công ty

`POST /amiskt/v1/get_company_info`  (item=postamisktv1getcompanyinfo)

API sử dụng để lấy thông tin của công ty.
Headers bắt buộc:
- ClientID — ClientID được MISA cấp khi đăng ký tích hợp
- X-MISA-AccessToken — access_token lấy từ API token


**Query**

- `branch_id` (Guid)  — ID của chi nhánh ở amis lấy từ đầu API lấy danh mục cơ cấu tổ chức(trường hợp để null là lấy thông tin của tổng công ty))

**Response**

- `Success` (string) **bắt buộc** — true - thành công, false - thất bại (xem thông tin chi tiết tại ErrorCode và ErrorMessage).
- `ErrorCode` (string) **bắt buộc** — Mã lỗi
- `ErrorMessage` (string) **bắt buộc** — Thông tin lỗi chi tiết.
- `Data` (string) **bắt buộc** — Dữ liệu trả về

**Header**

- `ClientID ` (string) **bắt buộc** — ClientID được MISA cấp khi đăng ký tích hợp
- `X-MISA-AccessToken` (string) **bắt buộc** — access_token lấy từ API token

**Body ví dụ**
```json
{
  "branch_id": "0e0a14cf-9e4b-4af9-875b-c490f34a581b"
}
```