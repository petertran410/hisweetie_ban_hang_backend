# Mã lỗi meInvoice

| ErrorCode | Nguyên nhân | Cách xử lý |
| SystemError | Lỗi hệ thống phía MeInvoice Core | Retry với exponential backoff; lặp lại → liên hệ support |
| TemplateNotExist | InvTemplateNo không tồn tại hoặc không khớp InvSeries | GET /invoice/templates để kiểm tra danh sách mẫu hợp lệ |
| APINotSupportTypeInvoice | SignType = 1 — endpoint này không hỗ trợ USB token | Dùng POST /invoice/publishing/token cho luồng USB |
| InvalidInvoiceData | Body request null hoặc sai format JSON | Kiểm tra cấu trúc JSON — field type, field bắt buộc |
| InActiveAppID | Ứng dụng ngừng theo dõi | Liên hệ MISA để nhận AppID |
| UnAuthorize | Sai mã token | Đăng nhập lại để lấy token mới |
| TokenExpiredCode | Token hết hạn | Cần gọi hàm RefreshToken |
| InvalidTokenCode | Token lỗi cần đăng nhập lại | Đăng nhập lại để lấy token mới |
| DuplicateTemplateName | Lỗi trùng tên mẫu | Thay đổi tên mẫu hóa đơn |
| DuplicateTemplateNo | Lỗi trùng ký hiệu | Thay đổi ký hiệu mẫu hóa đơn |
| DuplicateRefID | Trùng RefID | Đổi RefID |
| InvoiceTemplateNotExist | Mẫu hóa đơn không tồn tại | Tạo mẫu hóa đơn/ kiểm tra lại thông tin InvSeries |
| CreateInvoiceDataError | Tạo XML hóa đơn lỗi không xác định | |
| InvoiceDetail_{0} | Nếu mã lỗi bắt đầu bằng InvoiceDetail_{0} thì thông tin có tên trường dữ liệu phía sau không hợp lệ - Không thuộc loại được cho phép - Giá trị bắt buộc - không được trống - Vượt quá giới hạn MaxLength cho phép | Lỗi thông tin nào kiểm tra thông tin đó, kiểm tra về kiểu dữ liệu, số lượng ký tự, tính đúng đắn của dữ liệu |
| StockInTaxCode_NotInfo_{0}_{1} | Nếu mã lỗi bắt đầu bằng StockInTaxCode_NotInfo_{0}_{1} thì thông tin MST có nhưng thông tin đơn vị không có 0: Loại phiếu xuất kho 1: thông tin thiếu | Lỗi thông tin nào kiểm tra thông tin đó, kiểm tra về kiểu dữ liệu, số lượng ký tự, tính đúng đắn của dữ liệu |
| RequireError_{0} | Nếu bắt đầu bằng RequireError_{0} thì thông tin có tên trường dữ liệu phía sau không hợp lệ - Không thuộc loại được cho phép - Giá trị bắt buộc - không được trống - Vượt quá giới hạn MaxLength cho phép | Lỗi thông tin nào kiểm tra thông tin đó, kiểm tra về kiểu dữ liệu, số lượng ký tự, tính đúng đắn của dữ liệu |
| TaxRateInfo_VATRateName | Tên loại thuế suất trong Bảng tổng hợp thuế suất của hóa đơn có dữ liệu không hợp lệ | Bổ sung thêm thông tin tổng hợp thuế suất TaxRateInfo |
| InvoiceQuantityTooLarge | Số lượng hóa đơn gửi lên trong 1 Request quá số lượng cho phép | Nếu dữ liệu của 1 hóa đơn lớn, nên gửi tối đa 30 hóa đơn/request |
| XMLTooLong | File XML quá dài | Nếu số lượng dòng hàng quá lớn, nên tách thành nhiều hóa đơn, mỗi hóa đơn cập nhật lại trạng thái xuống client (số hóa đơn, mã tra cứu, mã CQT cấp, ...) |
| InvoiceNumberNotCotinuous | Số hóa đơn không liên tục | - PA chung là: gặp mã lỗi này thì retry gọi lại hàm phát hành - có 2 TH mã lỗi này thường gặp: - TH1: kỹ thuật đơn vị dùng vòng lặp for gửi request liên tục => Xử lý: Báo kỹ thuật xử lý mỗi khi phát hành xong 1 request thì sleep khoảng 3s - TH2: có nhiều điểm máy trạm phát hành đồng thời => Xử lý: Tư vấn đơn vị mỗi 1 điểm máy trạm phát hành sẽ theo 1 ký hiệu khác nhau |
| SignSoftDream78Exception | Lỗi ký số HSM | Liên hệ MISA |
| SignEsignHSMError | Lỗi ký số HSM | Liên hệ MISA |
| CallSignServiceFail | Lỗi ký số | CKS của đơn vị không đáp ứng việc ký số hóa đơn, thực hiện gọi api /get-certificates để kiểm tra chữ ký số đáp ứng |
| InvoiceDuplicated | Trùng hóa đơn - hóa đơn đã được phát hành | Nguyên nhân: Gọi nhiều request song song phát hành hóa đơn cùng 1 ký hiệu Gặp mã lỗi này thì retry gọi lại hàm phát hành, thực hiện xử lý tuần tự request => Xử lý: trường hợp retry vẫn bị thì liên hệ kỹ thuật MISA |
| Exception | Thực hiện bị Exception - Không rõ nguyên nhân | Liên hệ kỹ thuật MISA để tìm hiểu nguyên nhân |
| DeclarationNotExist | Chưa tồn tại Tờ khai/Thay đổi thông tin | Lập tờ khai và chờ CQT chấp nhận thì thực hiện phát hành hóa đơn |
| InvalidDeclaration | Chưa tồn tại Tờ khai/Thay đổi thông tin có trạng thái CQT chấp nhận | Lập tờ khai và chờ CQT chấp nhận thì thực hiện phát hành hóa đơn |
| ExistDeclarationNotReceive | Tồn tại tờ khai có trạng thái: Đã gửi CQT/ CQT Tiếp nhận | Chờ CQT chấp nhận tờ khai |
| ExistsInvoiceNextYear | Tồn tại hóa đơn của năm tiếp theo | Lập hóa đơn/ gửi tờ khai mới với loại hóa đơn sử dụng (thường liên quan đến hóa đơn có mã/không mã) |
| InvoiceTemplateNotValidInDeclaration | Tờ khai/Thay đổi thông tin không chứa loại hóa đơn đang phát hành | Lập hóa đơn/ gửi tờ khai mới với loại hóa đơn sử dụng (thường liên quan đến hóa đơn có mã/không mã) |
| InvalidInvoiceDate | Nếu ngày hóa đơn không hợp lệ, nhỏ hơn ngày của hóa đơn cuối cùng đã phát hành | Ngày hóa đơn phải đáp ứng không được nhỏ hơn ngày của số hóa đơn lớn nhất theo ký hiệu đang sử dụng. |
| InvoiceCannotReplace | Không thể thay thế hóa đơn đã hủy | Sai về nghiệp vụ, không có phương án xử lý |
| InvoiceCannotAdjust | Không thể điều chỉnh hóa đơn đã hủy/thay thế | Sai về nghiệp vụ, không có phương án xử lý |
| TaxReductionDateInValid | Ngày hóa đơn giảm thuế không hợp lệ | Ngày phát hành hóa đơn giảm thuế không nằm trong thời gian giảm thuế theo Quyết định |
| X509SubjectName | Không có SubjectName trên file XML đã ký | Lỗi về CKS, liên hệ các bên liên quan |
| X509Certificate | Không có chứng thư số | Lỗi về CKS, liên hệ các bên liên quan |
| InvoiceCannotReplaceByStatusNew | Hóa đơn gốc chưa được hủy, không thể thay thế | Cần hủy hóa đơn gốc trước khi phát hành/điều chỉnh hóa đơn |
| HasAdjustmentInvoice | Hóa đơn đã được lập hóa đơn điều chỉnh, không thể thay thế | Đã tồn tại hóa đơn điều chỉnh/thay thế, không thể thực hiện các nghiệp vụ điều chỉnh/thay thế nữa |
| BuyerTaxCode_TaxCodeInvalid | Mã số thuế người mua hàng không hợp lệ | - Có thể người dùng nhập thừa dấu cách => dùng hàm trim() cắt bỏ khoảng trắng thừa - Có thể do người dùng nhập ko đúng định dạng mã số thuế => báo người dùng nhập đúng định dạng |
| InvalidXMLContainEmoji | trong dữ liệu phát hành hóa đơn có truyền ký tự đặc biệt (ví dụ biểu tượng mặt cười) | Kiểm tra xem trong dữ liệu khách hàng nhập có ký tự đặc biệt không? Nếu có thì báo KH xóa ký tự này đi. |
| InvalidServiceRegisterDate_Supplier__ | Trường hợp nằm ngoài khoảng thời gian đăng ký sử dụng dịch vụ của Tổ chức cung cấp dịch vụ. | Đăng ký tờ khai mới |
| InvalidServiceRegisterDate_Transfer__ | Trường hợp nằm ngoài khoảng thời gian đăng ký sử dụng dịch vụ của Đơn vị truyền nhận. | Đăng ký tờ khai mới |
| InvalidServiceRegisterDate__ | Trường hợp nằm ngoài khoảng thời gian đăng ký sử dụng dịch vụ của Tổ chức cung cấp dịch vụ/Đơn vị truyền nhận. | Đăng ký tờ khai mới |