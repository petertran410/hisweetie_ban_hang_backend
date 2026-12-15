# MISA meInvoice — Open API (bản chuyển từ developer.misa.vn, tải 14/12/2026)

## [Phần chung] Overview

Tài liệu tích hợp hóa đơn điện tử MISA meInvoice.
Tài liệu này được biên soạn nhằm hướng dẫn chi tiết cho nhà phát triển ứng dụng trong quá trình tích hợp hệ thống hóa đơn điện tử MISA meInvoice vào các phần mềm, nền tảng hoặc hệ thống hiện có. Thông qua việc tích hợp, doanh nghiệp có thể:
- Tự động hóa quy trình phát hành hóa đơn điện tử
- Quản lý hóa đơn tập trung, chính xác và nhất quán
- Lưu trữ dữ liệu hóa đơn an toàn, thuận tiện tra cứu
- Đảm bảo tuân thủ các quy định hiện hành của pháp luật Việt NamThông tin kết nối
- Base URL: https://developer.misa.vn/apis/itg/meinvoice/Nội dung tài liệu bao gồm
- Cấu trúc API
- Cơ chế xác thực
- Cách gửi và nhận dữ liệu
- Hướng dẫn xử lý các tình huống phổ biến trong quá trình triển khai
- Ví dụ minh họa thực tế
- Mã nguồn mẫu
- Các lưu ý kỹ thuật quan trọngNhững nội dung này sẽ giúp đội ngũ phát triển:
- Rút ngắn thời gian triển khai
- Giảm thiểu sai sót trong quá trình tích hợp
- Dễ dàng kiểm thử, vận hành và mở rộng hệ thốngKhuyến nghị dành cho nhà phát triển
- Hiểu rõ quy trình tích hợp tổng thể
- Nắm chắc yêu cầu kỹ thuật của hệ thống MISA meInvoice
- Đảm bảo việc triển khai diễn ra đúng chuẩn, ổn định và hiệu quảCác Service của MeInvoice đều là RESTful Web Services có thuộc tính như sau:
Tất cả các Request gọi lên hệ thống MeInvoice đều phải chứa thông tin Authorization trong Header như sau:
 GET/POST: <url>
 Headers:
 ClientID: MISA cung cấp
 Content-Type: application-json
 Authorization: Bearer <token>
Kết quả trả về thường là 1 chuỗi JSON có định dạng như sau:
-Đối với các api liên quan đến luồng tạo HĐ nháp
 {
 "success":true/false,
 "errorCode": "Mã lỗi",
 "descriptionErrorCode": "Mô tả lỗi",
 "errors": "Danh sách mô tả lỗi",
 "data": "Dữ liệu phản hồi"
 "customData": "thông tin khác"
 }
-Đối với các api liên quan đến luồng phát hành 
 {
 "success":true/false,
 "errorCode": "Mã lỗi",
 "descriptionErrorCode": "Mô tả lỗi",
 "createInvoiceResult": "Kết quả tạo hóa đơn",
 "publishInvoiceResult": "Kết quả phát hành hóa đơn",
 "errors": "Danh sách mô tả lỗi",
 "data": "Dữ liệu phản hồi"
 "customData": "thông tin khác"
 }
Trong đó:
- Success: Trạng thái phản hồi của api
- Data: Là kết quả trả về của việc thực hiện yêu cầu. Trong các phần mô tả service phía dưới, khi nhắc đến Respose sẽ chính là dữ liệu trong thuộc tính này
- ErrorCode: Mã lỗi trả về trong trường hợp gọi Service lỗi
- Error: Kết quả trả về của mỗi API (khi có lỗi)
- DescriptionErrorCode: mô tả chi tiết mã lỗi và cách xử lý nếu có
- CreateInvoiceResult: Kết quả trả về của API tạo dữ liệu XML khi dùng SignType = 1
- PublishInvoiceResult: Kết quả trả về của API phát hành hóa đơn

## [Phần chung] What's New?

Hướng dẫn tích hợp Bổ sung lý do thay thế/điều chỉnh theo phụ lục XVII - Dự thảo XML
Bổ sung lý do thay thế/điều chỉnh hóa đơn theo Phụ lục XVII, Dự thảo XML
Lưu ý: Các API lưu và phát hành hóa đơn không thay đổi. Hệ thống chỉ thay đổi cách truyền thông tin về lý do thay thế/điều chỉnh hóa đơn theo hướng dẫn dưới đây.1. Mô tả thay đổi
1.1. Hiện tại
Khi phát hành hóa đơn thay thế hoặc điều chỉnh, thông tin lý do thay thế/điều chỉnh chưa bắt buộc phải truyền.
1.2. Nội dung thay đổi
Theo Phụ lục XVII, Dự thảo XML, thông tin lý do thay thế/điều chỉnh được cập nhật như sau:
- Lý do thay thế/điều chỉnh được hiển thị trên XML bằng mã lý do.
- Mã lý do được ghi tại thẻ <LDDCTThe> thuộc thẻ cha <TTHDLQuan>.
- Đơn vị tích hợp chỉ cần truyền mã lý do thay thế/điều chỉnh.
- Trường mã lý do là bắt buộc đối với hóa đơn thay thế hoặc điều chỉnh.
- Thời gian dự kiến áp dụng: ngày 15/12/2026.2. Trường dữ liệu mới trong InvoiceData
Bổ sung trường AdjustReplaceReasonCode vào object hóa đơn OriginalInvoice.
Trường này bắt buộc nhập đối với hóa đơn điều chỉnh hoặc thay thế.
/// <summary>/// 
Mã lý do thay thế/điều chỉnh.
Giá trị được truyền theo danh sách mã lý do quy định bên dưới.
/// </summary>///
public int? AdjustReplaceReasonCode { get; set; }
Thông tin trường dữ liệu
| Thuộc tính | Kiểu dữ liệu | Diễn giải |
| AdjustReplaceReasonCode | int? | Mã lý do thay thế/điều chỉnh theo danh mục tại Phụ lục XVII |
| Phạm vi áp dụng | Hóa đơn thay thế hoặc điều chỉnh | Bắt buộc truyền khi ReferenceType = 1 hoặc ReferenceType = 2 |
| Thẻ XML tương ứng | | Thuộc thẻ cha |
3. Danh mục mã lý do thay thế/điều chỉnh
Danh mục dưới đây được tổng hợp theo Phụ lục XVII, Dự thảo XML phiên bản ngày 15/08/2026.
| Mã | Tên lý do | Ghi chú |
| 1 | Điều chỉnh giá trị quyết toán dự án đầu tư khi có sự thay đổi về đơn giá, khối lượng; điều chỉnh giá bán theo quy định của pháp luật chuyên ngành | Điểm a.1 khoản 5 Điều 10 Thông tư 91 |
| 2 | Điều chỉnh giá trị, khối lượng trên cơ sở kết luận của cơ quan nhà nước có thẩm quyền theo quy định của pháp luật có liên quan | Điểm a.2 khoản 5 Điều 10 Thông tư 91 |
| 3 | Điều chỉnh giá bán buôn điện giữa Tập đoàn Điện lực Việt Nam với các Tổng công ty Điện lực và giữa các Tổng công ty Điện lực với các Công ty Điện lực | Điểm a.3 khoản 5 Điều 10 Thông tư 91 |
| 4 | Điều chỉnh do chiết khấu thương mại | Điểm b khoản 5 Điều 10 Thông tư 91 |
| 5 | Điều chỉnh do trả lại hàng hóa không phải là tài sản thuộc diện phải đăng ký quyền sử dụng, quyền sở hữu theo quy định của pháp luật và tài sản đã được đăng ký theo tên người mua | Điểm c.1 khoản 5 Điều 10 Thông tư 91 |
| 6 | Thay thế do trả lại hàng hóa là tài sản thuộc diện phải đăng ký quyền sử dụng, quyền sở hữu theo quy định của pháp luật và tài sản đã được đăng ký theo tên người mua | Điểm c.2 khoản 5 Điều 10 Thông tư 91 |
| 7 | Điều chỉnh do hoàn phí, giảm phí, giảm hoa hồng môi giới bảo hiểm và các khoản chi để giảm thu khác theo quy định của pháp luật kinh doanh bảo hiểm | Điểm c.3 khoản 5 Điều 10 Thông tư 91 |
| 8 | Điều chỉnh do hủy hoặc chấm dứt giao dịch và hủy một phần việc cung cấp dịch vụ khi thu tiền trước cho nhiều kỳ | Điểm c.4 khoản 5 Điều 10 Thông tư 91 |
| 9 | Điều chỉnh do hoàn phí của tổ chức tín dụng, tổ chức cung ứng dịch vụ thanh toán không dùng tiền mặt khi thực hiện hoạt động ngân hàng, cung ứng dịch vụ thanh toán không dùng tiền mặt đã lập hóa đơn thu phí dịch vụ | Điểm d khoản 5 Điều 10 Thông tư 91 |
| 10 | Điều chỉnh đối với dịch vụ viễn thông mà khách hàng sử dụng thẻ trả trước dịch vụ viễn thông di động để thanh toán cước dịch vụ trả sau, nhắn tin ủng hộ từ thiện và các dịch vụ viễn thông khác được chấp nhận thanh toán bằng thẻ trả trước theo quy định của pháp luật | Điểm đ khoản 5 Điều 10 Thông tư 91 |
| 11 | Điều chỉnh do có sự thay đổi về giá trị bán khí thiên nhiên thực tế do phải quy đổi ra Việt Nam đồng khi thanh toán thực tế | Điểm e khoản 5 Điều 10 Thông tư 91 |
| 12 | Điều chỉnh đối với hóa đơn đổi, hoàn chứng từ vận chuyển hàng không | Điểm d khoản 1 Điều 10 Thông tư 91 |
| 13 | Điều chỉnh hoặc thay thế cho hóa đơn đã lập sai | Điều 10 Thông tư 91 |
| 14 | Thay thế hóa đơn điện tử đã lập sai là hóa đơn điện tử khởi tạo từ máy tính tiền | Điểm c khoản 1 Điều 10 Thông tư 91 |
4. Cách truyền dữ liệu hiện tại
| Thông tin | Kiểu dữ liệu | Diễn giải |
| ReferenceType | int | Tính chất hóa đơn: • 1: Thay thế • 2: Điều chỉnh |
| OrgInvoiceType | int | Loại hóa đơn bị thay thế/điều chỉnh: • 1: Hóa đơn theo Nghị định 123 |
| OrgInvTemplateNo | string | Mẫu số hóa đơn bị thay thế/điều chỉnh. Ví dụ: Ký hiệu hóa đơn là 1C24MAA thì OrgInvTemplateNo = "1" |
| OrgInvSeries | string | Ký hiệu hóa đơn bị thay thế/điều chỉnh. Ví dụ: Ký hiệu hóa đơn là 1C24MAA thì OrgInvSeries = "C24MAA" |
| OrgInvNo | string | Số hóa đơn bị thay thế/điều chỉnh |
| OrgInvDate | string | Ngày của hóa đơn bị thay thế/điều chỉnh |
| InvoiceNote | string | Nội dung lý do thay thế/điều chỉnh |
5. Cách truyền dữ liệu mới
Ngoài các trường dữ liệu hiện có, đơn vị tích hợp cần truyền thêm trường AdjustReplaceReasonCode.
| Thông tin | Kiểu dữ liệu | Diễn giải |
| ReferenceType | int | Tính chất hóa đơn: • 1: Thay thế • 2: Điều chỉnh |
| OrgInvoiceType | int | Loại hóa đơn bị thay thế/điều chỉnh: • 1: Hóa đơn theo Nghị định 123 |
| OrgInvTemplateNo | string | Mẫu số hóa đơn bị thay thế/điều chỉnh. Ví dụ: Ký hiệu hóa đơn là 1C24MAA thì OrgInvTemplateNo = "1" |
| OrgInvSeries | string | Ký hiệu hóa đơn bị thay thế/điều chỉnh. Ví dụ: Ký hiệu hóa đơn là 1C24MAA thì OrgInvSeries = "C24MAA" |
| OrgInvNo | string | Số hóa đơn bị thay thế/điều chỉnh |
| OrgInvDate | string | Ngày của hóa đơn bị thay thế/điều chỉnh |
| InvoiceNote | string | Nội dung lý do thay thế/điều chỉnh |
| AdjustReplaceReasonCode | int | Mã lý do thay thế/điều chỉnh theo danh mục tại Phụ lục XVII. Bắt buộc truyền đối với hóa đơn thay thế hoặc điều chỉnh |

## [Phần chung] Changelog

Change Log
- 17/11/2026 - Bổ sung hướng dẫn tích hợp mã lý do thay thế/ điều chỉnhtheo dự thảo XML mới
- 11/11/2026 - Bổ sung tài liệu API Hóa đơn điện tử cho loại hình kinh doanh xe, chi tiết xem tại mô tả đối tượng
- 21/08/2026 — Bổ sung tài liệu API Biên lai điện tử (Receipt123): lấy token, danh sách mẫu biên lai, phát hành AllInOne, tra cứu trạng thái, tải dữ liệu.

## [Phần chung] Authentication

🔐 Tổng quan cơ chế xác thực
MeInvoice sử dụng cơ chế Token Authentication để xác thực và phân quyền cho các ứng tới hệ thống API. Trước khi gọi các API nghiệp vụ, nhà phát triển cần thực hiện yêu cầu lấy token thông qua endpoint POST /invoice/token bằng cách cung cấp thông tin đăng nhập hợp lệ cùng với ClientID và ClientSecret do MISA cấp.
Sau khi xác thực thành công, hệ thống sẽ trả về một token truy cập. Token này sẽ được sử dụng trong phần Authorization của Header ở các request tiếp theo để cho phép ứng dụng truy cập và thao tác với các tài nguyên của MeInvoice. Đây là bước bắt buộc trong quy trình tích hợp, giúp đảm bảo các yêu cầu gửi lên hệ thống đều được xác minh hợp lệ, an toàn và đúng quyền truy cập.

## [Hướng dẫn] Lưu ý khi bắt đầu

| Thông tin | Diễn giải |
| SignType | Kiểu ký số khi sử dụng API 1: Ký số qua USB/file mềm 2: Ký số qua HSM, có hiển thị CKS 5: Ký số sau loại Hóa đơn MTT, không hiển thị CKS SignType = 2 hỗ trợ các loại Chứng thư số của: Esign nâng cao, Softdream, CyberLotus, ICORP (gọi API /get-certificates, nếu danh sách có trả về là ký được) SignType = 5: nếu sử dụng hóa đơn MTT |
| Trường hợp dữ liệu có thập phân | - Việc thể hiện bao nhiêu số thập phân được định nghĩa trong tag: OptionUserDefined - Việc Round số chữ số thập phân phải khớp với số lượng được định nghĩa trong OptionUserDefined - Khuyến nghị Round từng phần rồi cộng tổng thay vì cộng tổng xong Round |
| Ký hiệu hóa đơn | - Sẽ thay đổi theo năm. VD năm 2024, ký hiệu là 1C24MYY thì sang năm 2025, ký hiệu sẽ đổi thành 1C25MYY (hệ thống MISA tự động xử lý theo thông tin InvDate) |
| Xem hóa đơn Tạo nháp | https://app3.meinvoice.vn (Menu Hóa đơn/Hóa đơn hoặc HĐ từ máy tính tiền) |
| Xem hóa đơn đã phát hành tại | https://app3.meinvoice.vn (Menu Báo cáo/Bảng kê hóa đơn đã sử dụng) |
| Xác định loại hình hóa đơn | Dùng ký tự đầu tiên của ký hiệu để xác định: XC25TYY X = 1: hóa đơn GTGT X = 2: hóa đơn bán hàng X = 5: vé điện tử X = 6: phiếu xuất kho VD: 1C25TYY (hóa đơn GTGT loại hóa đơn thường của năm 2025, ký hiệu YY) |
| Xác định loại hóa đơn Có mã/Không mã | Dùng ký tự thứ 2 của ký hiệu để xác định: 1X25MYY X = C: hóa đơn có mã X = K: hóa đơn không mã VD: 1C25MYY (hóa đơn GTGT loại hóa đơn từ MTT của năm 2025, ký hiệu YY) |
| Xác định hình thức hóa đơn Thường/ HĐ từ máy tính tiền | Dùng ký tự thứ 5 của ký hiệu để xác định: 1C25XYY X = T: hóa đơn thường X = M: hóa đơn từ máy tính tiền VD: 1C25MYY (hóa đơn GTGT loại hóa đơn từ MTT của năm 2025, ký hiệu YY) |
| Các trường hợp gặp mã lỗi cần retry (phát hành lại - khi chạy luồng auto) | InvoiceDuplicated InvoiceNumberNotCotinuous |
| Xử lý request | Bắt buộc PHẢI xử lý request tuần tự với mỗi ký hiệu hóa đơn. - Vòng lặp: [Gửi request => nhận response => xử lý response => lưu lại thông tin hóa đơn] |

## [Hướng dẫn] Xử lý Response

| Thông tin | Diễn giải |
| Rate limit | { "Success": false, "ErrorCode": "TooManyRequests", "DescriptionErrorCode": "Quá giới hạn X lần gọi trong 60 giây." } Response sẽ trả HttpStatus = 429 X: số lượng request tối đa được gọi theo mô tả của mỗi API |
| ErrorCode | { "Success": true, "ErrorCode": null, "DescriptionErrorCode": null, "CreateInvoiceResult": null, "PublishInvoiceResult": "[{\"RefID\":\"d5ee2b82-8151-446b-b928-694518...,\"ErrorCode\":\"ExistsInvoiceNextYear\",\"DescriptionErrorCode\":\"Đã phát sinh hóa đơn của năm tiếp theo\",\"ErrorData\":null,\"CustomData\":null}]" } Thứ tự xử lý: Kiểm tra Success -> ErrorCode -> PublishInvoiceResult[i].ErrorCode Ví dụ: - Success = true -> PublishInvoiceResult[i].ErrorCode = empty => Hóa đơn phát hành thành công - Success = false-> PublishInvoiceResult[i].ErrorCode != empty -> Xem nguyên nhân DescriptionErrorCode -> Xử lý lỗi -> Phát hành lại hóa đơn ================== { "Success": false, "ErrorCode": "APINotSupportTypeInvoice", "DescriptionErrorCode": "Không hỗ trợ giá trị SignType = 1 (tham khảo API /publishing/token)", "CreateInvoiceResult": null, "PublishInvoiceResult": null } Ví dụ: Success = false -> Kiểm tra ErrorCode -> Xem nguyên nhân DescriptionErrorCode -> Xử lý -> Phát hành lại hóa đơn Tương tự xử lý với CreateInvoiceResult |

## [Hướng dẫn] Phát hành hóa đơn lên cloud

Đây là luồng để có thể phát hành thành công một hóa đơn
- {"StepID": "6dc2d55b-8e7d-11f1-9e9d-005056b2d809", "EndpointID": "019e5d69-9cb4-7b94-9709-e4b75e361c3b", "StepOrder": 0, "Description": "Gọi API lấy token (nên lấy token và lưu lại để sử dụng cho các lần sau)"}
- {"StepID": "6dc31b07-8e7d-11f1-9e9d-005056b2d809", "EndpointID": "019e5df8-4ab2-7a8b-955a-e5db6a728097", "StepOrder": 1, "Description": "Gọi API lấy danh sách mẫu hóa đơn (nên lưu lại data để dùng cho các lần sau, khi có thay đổi mẫu mới cần gọi lại để update)"}
- {"StepID": "6dc36f0e-8e7d-11f1-9e9d-005056b2d809", "EndpointID": "27da3a85-6958-11f1-9f48-005056b30128", "StepOrder": 2, "Description": "Gọi API để xem trước hóa đơn để kiểm tra thông tin đã đúng hay chưa (tùy chọn)"}
- {"StepID": "6dc3b074-8e7d-11f1-9e9d-005056b2d809", "EndpointID": "785b9422-6583-11f1-9f48-005056b30128", "StepOrder": 3, "Description": "Gọi API để phát hành hóa đơn /vé điện tử/biên lai điện tử"}

## [Hướng dẫn] Phát hành hóa đơn lên Cloud (ký số bằng USB token)

I. Call api tạo dữ liệu XML cho hóa đơn/vé điện tử
II. Call api (local) để thực hiện ký số cho file xml tạo ở bước 1
III. Call api phát hành file xml đã ký số ở bước 2 lên hệ thống cloud MISA và thuế
Link tải tool ký số: Tại đây
Luồng thực hiện: Tạo XML thô -> Ký số XML thô -> Phát hành XML đã ký số
- {"StepID": "a7cad580-f225-11f1-9e9d-005056b2d809", "EndpointID": "019e5d69-9cb4-7b94-9709-e4b75e361c3b", "StepOrder": 0, "Description": "API lấy token"}
- {"StepID": "a7cb62b1-f225-11f1-9e9d-005056b2d809", "EndpointID": "019e5df8-4ab2-7a8b-955a-e5db6a728097", "StepOrder": 1, "Description": "API lấy mẫu hóa đơn"}
- {"StepID": "a7cbab6e-f225-11f1-9e9d-005056b2d809", "EndpointID": "019fc2b2-70fe-7e0f-b9a5-2fdfff4a4752", "StepOrder": 2, "Description": "API tạo XML thô"}
- {"StepID": "a7cc060f-f225-11f1-9e9d-005056b2d809", "EndpointID": "019fc2c4-98d4-7222-bb51-9d856412c757", "StepOrder": 3, "Description": "API ký số local"}
- {"StepID": "a7cc5429-f225-11f1-9e9d-005056b2d809", "EndpointID": "019fc2cd-2abc-7371-b919-25a5062e60d5", "StepOrder": 4, "Description": "API phát hành hóa đơn"}

## [Hướng dẫn] Tạo hóa đơn nháp lên web app Meinvoice

Luồng này để thực hiện đẩy hóa đơn nháp lên hệ thống web app meinvoice
- {"StepID": "4f432a5f-d8c8-11f1-9e9d-005056b2d809", "EndpointID": "019f3637-7cd1-734e-8b68-81be18d36e87", "StepOrder": 0, "Description": "Gọi và lưu lại (không gọi liên tục)"}
- {"StepID": "4f438122-d8c8-11f1-9e9d-005056b2d809", "EndpointID": "019f363f-1ec7-70c3-9eae-e3a98a03ac98", "StepOrder": 1, "Description": "Lấy danh sách mẫu hóa đơn (một số thông tin cần để truyền vào api insert, lưu lại vì thông tin này ít thay đổi. chỉ nên đồng bộ thủ công khi cần)"}
- {"StepID": "4f43d7bd-d8c8-11f1-9e9d-005056b2d809", "EndpointID": "019f92e2-dbf0-75de-8484-8cba3ece8ee7", "StepOrder": 2, "Description": "Tạo hóa đơn"}
- {"StepID": "4f442b75-d8c8-11f1-9e9d-005056b2d809", "EndpointID": "019f9338-6aa6-737e-bf8b-2c7dc104e877", "StepOrder": 3, "Description": "API chức năng không bắt buộc trong luồng"}
- {"StepID": "4f448618-d8c8-11f1-9e9d-005056b2d809", "EndpointID": "019f934c-8446-7be9-b507-28203438baa7", "StepOrder": 4, "Description": "API chức năng không bắt buộc trong luồng"}
- {"StepID": "4f44e6a0-d8c8-11f1-9e9d-005056b2d809", "EndpointID": "019f9386-0d9e-73ae-a9ba-bdc9bd21a534", "StepOrder": 5, "Description": "API chức năng không bắt buộc trong luồng"}
- {"StepID": "4f452a2b-d8c8-11f1-9e9d-005056b2d809", "EndpointID": "019f9319-cee4-708c-bda9-160e12ec757a", "StepOrder": 6, "Description": "Xóa hóa đơn chưa phát hành"}

## Lấy thông tin xác thực

### Lấy thông tin xác thực — Lấy mã xác thực

`POST /invoice/token`  (item=postinvoicetoken)

Chức năng này cung cấp phương thức lấy Access Token để xác thực (Authentication) và phân quyền (Authorization) khi truy cập các API của MeInvoice. Giá trị này chỉ áp dụng với API thực hiện phát hành hóa đơn, API tạo hóa đơn nháp có hàm lấy Token khác
Để nhận được Access Token, nhà phát triển cần cung cấp thông tin xác thực hợp lệ. Sau khi xác thực thành công, hệ thống sẽ trả về một Access Token, token này sẽ được sử dụng trong các lần gọi API tiếp theo.
MeInvoice sử dụng cơ chế Token Authentication để bảo vệ các tài nguyên của hệ thống. Vì vậy, tất cả các yêu cầu (Request) gửi đến API của MeInvoice đều bắt buộc phải chứa Access Token trong Header Authorization. Hệ thống sẽ kiểm tra tính hợp lệ của token trước khi xử lý yêu cầu.
Việc sử dụng Access Token giúp đảm bảo chỉ các ứng dụng đã được xác thực và được cấp quyền mới có thể truy cập vào các API của MeInvoice.
Giới hạn 10 lượt gọi request/60s
Luồng xác thực 2 lớp (2fa):
Gọi API /invoice/token -> gặp lỗi (ErrorCode: TwoFactorAuthen) -> gọi API /invoice/token/2fa để xác thực -> lấy được token -> nếu token hết hạn -> gọi API /invoice/token/refresh (hoặc gọi lại /invoice/token) -> ra token mới
Nếu ghi nhớ thiết bị ở API /invoice/token/2fa thì khi call API /invoice/token truyền vào DeviceID sẽ không cần xác thực lại


**Query**

- `taxcode` (string) **bắt buộc** — Mã số thuế của người bán
- `username` (string) **bắt buộc** — Email/sđt đăng nhập vào sản phẩm meinvoice
- `password` (string) **bắt buộc** — Mật khẩu của tài khoản
- `deviceId` (string)  — Id thiết bị lưu trữ (đã được xác thực ở api /token/2fa

**Response**

- `Success` (Bool)  — Trạng thái của request sau khi gọi đến API _vd: true/false_
- `Data` (string)  — Dữ liệu token trả về
- `ErrorCode` (string)  — Mã lỗi trả về nếu có
- `Errors` (string)  — Chi tiết lỗi
- `CustomData` (string)  — Thông tin khác

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `ClientID` (string) **bắt buộc** — Thông tin được cấp bởi MISA _vd: Thông tin được cấp bởi MISA_
- `ClientSecret` (string) **bắt buộc** — Thông tin được cấp bởi MISA _vd: Thông tin được cấp bởi MISA_

**Mô tả thông tin CustomData khi gặp lỗi TwoFactorAuthen**

{
 "Data": {
 "MISAID": null,
 "PhoneNumber": null,
 "Email": null,
 "FirstName": null,
 "LastName": null,
 "ComplexityPassword": null,
 "AccessToken": null,
 "RefreshToken": null,
 "TokenType": null,
 "ExpiresIn": null,
 "User": {
 "UserName": "integration@software.misa.com.vn",
 "Id": "7315ebb4-a807-4c5c-8ab4-1f3d415ee66c",
 "Email": null,
 "PhoneNumber": null,
 "FirstName": null,
 "LastName": null,
 "TwoFactorEnabled": true, 
 "IsForce2FA": true
 },
 "Default": {
 "Email": false,
 "PhoneNumber": false,
 "AppAuthenticator": true //xác thực qua app (sử dụng làm giá trị của HasAuthenticator ở API /invoice/token/2fa)
 },
 "SendMethod": null,
 "UrlCallback": null,
 "ErrorCode": null,
 "Message": null,
 "HasAuthenticator": false,
 "Id": null
 },
 "Status": {
 "Type": "success",
 "Code": 200,
 "Message": "Bạn vui lòng nhập chính xác mã xác nhận từ Ứng dụng xác thực của bạn (Google, Microsoft) vào ô dưới để đăng nhập vào tài khoản MISA.",
 "Error": true,
 "ErrorCode": 122
 }
}

**Body ví dụ**
```json
{  
    "taxcode": "mã số thuế",
    "username": "email/sđt",
    "password": "mật khẩu"
}
```

### Lấy thông tin xác thực — Xác thực tài khoản bước 2

`POST /invoice/token/2fa`  (item=postinvoice2fa)

Chức năng này cung cấp phương thức xác thực tài khoản để lấy Acces token khi truy cập các API của MeInvoice.
Giới hạn 10 lượt gọi request/60s
Nếu ghi nhớ thiết bị bước này (Remember = true, định nghĩa DeviceID) thì khi call API /invoice/token truyền vào DeviceID đã định nghĩa sẽ không cần xác thực lại.


**Query**

- `UserID` (string) **bắt buộc** — ID của user lấy được từ api /token (Data)
- `DeviceID` (string) **bắt buộc** — Mã thiết bị sử dụng (để phân biệt các thiết bị: PC, mobile, ...)
- `Remember` (boolean) **bắt buộc** — Lưu trữ thiết bị (true là có lưu trữ)
- `Code` (string) **bắt buộc** — Mã xác thực (nhận từ ứng dụng xác thực hoặc email)
- `TaxCode` (string) **bắt buộc** — Mã số thuế dùng để lấy 2fa
- `HasAuthenticator` (Bool)  — True:Xác thực qua Ứng dụng/ False: Xác thực qua email/sđt (lấy từ AppAuthenticator ở API /invoice/token)
- `UserName` (string) **bắt buộc** — username đăng nhập meinvoice

**Header**

- `ClientID` (string) **bắt buộc** — Key kết nối được cấp khi đăng ký sản phẩm
- `ClientSecret` (string) **bắt buộc** — Thông tin được cấp bởi MISA

**Body ví dụ**
```json
{
	"UserID": "{{id lấy từ API /token}}",
	"DeviceID": "{{id_biet_bi}}",
	"Remember,": true,
	"Code": "{{mã OTP}}",
    "TaxCode": "{{TaxCode ở API /token}}",
    "HasAuthenticator": true,
    "UserName": "{{username ở API /token}}"
}
```

### Lấy thông tin xác thực — Làm mới mã xác thực

`POST /invoice/token/refresh`  (item=postinvoicetokenrefresh)

Chức năng này cung cấp phương thức làm mới Acces token đã hết hạn khi truy cập các API của MeInvoice.
Giới hạn 10 lượt gọi request/60s
Khi lấy được token ở bước /invoice/token/2fa mà token này hết hạn thì dùng token đã hết hạn đó để làm mới
User case:
B1: Token A hết hạn -> refresh -> Token mới (tạm gọi là B)
Token B hết hạn -> gọi lại B1 (đầu vào là token A)


**Query**

- `tokenExpriedDate` (string) **bắt buộc** — Giá trị token đã hết hạn _vd: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."_

**Body ví dụ**
```json
"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ6..."
```

## Chứng thư số

### Chứng thư số — Lấy danh sách chứng thư số

`GET /invoice/get-certificates`  (item=getinvoicegetcertificates)

Api lấy danh sách chứng thư số dạng HSM hoặc MISA eSign nâng cao.
Chú ý : Nếu kết quả trả về trong respone không có bản ghi nào, đồng nghĩa với việc đơn vị chưa có kết nối chữ ký số từ xa (HSM hoặc MISA eSign nâng cao) - chưa đủ điều kiện để phát hành hóa đơn với SignType = 2


**Header**

- `ClientID` (string) **bắt buộc** — Thông tin được cấp bởi MISA _vd: Thông tin được cấp bởi MISA_
- `Authorization` (string) **bắt buộc** — Token lấy ở api Lấy token Authorization _vd: Bearer eyxdJknth......._

## Mẫu hóa đơn

### Mẫu hóa đơn — Lấy danh sách mẫu hóa đơn

`GET /invoice/templates`  (item=getinvoicetemplates)

API lấy danh sách mẫu hóa đơn/vé có sẵn của doanh nghiệp để chuẩn bị phát hành.
Tham số:
- invoiceWithCode — true: lấy mẫu hóa đơn có mã
- ticket — true: lấy mẫu vé
- year — năm phát hành (mặc định: năm hiện tại)
- haveTempOld — true: bao gồm mẫu cũTrả về: danh sách mẫu gồm InvSeries (ký hiệu), InvTemplateNo (mẫu số), InvTemplateName (tên mẫu).
Cần kiểm tra InvSeries và InvTemplateNo hợp lệ trước khi gọi phát hành.
Giới hạn 10 lượt gọi request/60s


**Path**

- `invoiceWithCode` (bool)  — true/false : đánh dấu có phải HĐ/Vé thuộc loại có mã của CQT hay không _vd: true_
- `ticket` (bool)  — true/false : đánh dấu có phải vé điện tử hay không _vd: false_
- `year` (string)  — truyền lên năm muốn lấy ký hiệu HĐ/Vé _vd: 2026_

**Response**

- `Success` (bool)  — trạng thái gọi API
- `ErrorCode` (string)  — Mã lỗi nếu có
- `Errors` (list)  — Mã lỗi nếu có
- `Data` (List<Template>)  — Danh sách mẫu hóa đơn - Xem mô tả Template
- `CustomData` (string)  — Thông tin customdata nếu có

**Header**

- `Content-Type` (string) **bắt buộc** — application-json _vd: application-json_
- `ClientID` (string) **bắt buộc** — Thông tin được cấp bởi MISA _vd: Thông tin được cấp bởi MISA_
- `Authorization` (string) **bắt buộc** — Token lấy ở api Lấy token Authorization _vd: Bearer eyxdJknth......._

**Mô tả đối tượng Template**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| IPTemplateID | string | ID mẫu hóa đơn |
| CompanyID | integer | ID của công ty |
| TemplateName | string | Tên mẫu hóa đơn |
| InvTemplateNo | string | Mẫu số hóa đơn |
| InvSeries | string | Ký hiệu hóa đơn |
| OrgInvSeries | string | Ký hiệu hóa đơn rút gọn |
| CreatedDate | string | Ngày tạo |
| ModifiedDate | string | Ngày sửa đổi |
| Inactive | boolean | Trạng thái không hoạt động |
| IsInheritFromOldTemplate | boolean | Xác định có kế thừa từ mẫu cũ không |
| IsSendSummary | boolean | Xác định có gửi bảng tổng hợp không |
| IsTemplatePetrol | boolean | Xác định có phải là mẫu hóa đơn xăng dầu không |
| IsMoreVATRate | boolean | Xác định có nhiều mức thuế VAT không |

## Phát hành hóa đơn

### Phát hành hóa đơn — Phát hành hóa đơn/vé

`POST /invoice/publishing`  (item=postinvoicepublishing)

API phát hành hóa đơn điện tử với dữ liệu đầy đủ (InvoiceData) trong một lần gọi.
Luồng chuẩn (HSM/Không ký — SignType 2/5):
- Lấy token (POST /invoice/token) — token hạn 14 ngày, tái sử dụng
- Lấy danh sách mẫu (GET /invoice/templates) — kiểm tra InvSeries/InvTemplateNo hợp lệ
- (Optional) Xem trước hóa đơn (POST /invoice/unpublishview) — link tồn tại 5 phút
- POST endpoint này với SignType và InvoiceData[]
- Kiểm tra PublishInvoiceResult[].ErrorCode — null = thành công
- Lưu TransactionID để tra cứu sauQuy tắc: Xử lý request tuần tự theo từng ký hiệu hóa đơn. Tối đa 30 hóa đơn/request. Tối đa 400 dòng/hóa đơn. RefID phải unique.
- Tra cứu hóa đơn tại: https://app3.meinvoice.vn/v3/bao-cao/bang-ke-hdLưu ý trước khi phát hành: Xem tại đây
Hướng dẫn xử lý Response: Xem tại đây


**Query**

- `SignType` (int) **bắt buộc** — Loại ký số _vd: 2_
- `InvoiceData` (List<InvoiceData>)  — Danh sách hóa đơn - Xem mô tả InvoiceData
- `PublishInvoiceData` (object)  — NULL

**Response**

- `Success` (bool)  — Trạng thái của request
- `ErrorCode` (string)  — mã lỗi nếu có
- `DescriptionErrorCode` (string)  — mô tả mã lỗi
- `CreateInvoiceResult` (string)  — NULL
- `PublishInvoiceResult` (string)  — [danh sách thông tin hóa đơn sau phát hành]

**Header**

- `Content-Type` (string)  — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string) **bắt buộc** — ClientID cấp khi đăng ký subscription MeInvoice trên Developer Portal.

**Mô tả đối tượng InvoiceData**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| Dữ liệu chung | | | |
| RefID | guid | x | Mã tham chiếu của hóa đơn (check trùng hóa đơn theo key này, lưu lại để xử lý nghiệp vụ về sau, MISA kiến nghị định danh mã này theo từng đơn hàng phát sinh) |
| InvSeries | string | x | Ký hiệu hóa đơn (Lấy từ API /templates) |
| InvDate | string | x | Ngày phát hành hóa đơn (định dạng yyyy-MM-dd) |
| CurrencyCode | string | | Mã tiền tệ (mặc định VND) |
| ExchangeRate | decimal | | Tỷ giá (mặc định 1) |
| PaymentMethodName | string | x | Hình thức thanh toán (mặc định TM/CK) |
| IsInvoiceSummary | boolean | x | True: nếu hóa đơn gửi theo bảng tổng hợp (đối với hóa đơn không mã, lấy từ api templates) mặc định false |
| IsSendEmail | bool | | Có gửi email khi phát hành thành công không (Chỉ thực hiện gửi ở Product, không gửi với tài khoản sandbox) |
| ReceiverName | string | | Tên người nhận email |
| ReceiverEmail | string | | Địa chỉ nhận email, phân tách bởi dấu ; (chấm phảy) - Tối đa 255 ký tự |
| SellerShopCode | string | | Mã cửa hàng |
| SellerShopName | string | | Tên cửa hàng |
| Dữ liệu về người mua | | | |
| BuyerCode | string | | Mã của người mua (có thể dùng để hạch toán kế toán) |
| BuyerLegalName | string | x (nếu có BuyerTaxCode) | Tên đơn vị/ Tên doanh nghiệp |
| BuyerTaxCode | string | | Mã số thuế của người mua |
| BuyerAddress | string | x (nếu có BuyerTaxCode) | Địa chỉ của người mua |
| BuyerFullName | string | | Họ và tên của người mua |
| BuyerPhoneNumber | string | | Số điện thoại của người mua |
| BuyerEmail | string | | Email của người mua (chỉ được phép 1 email) |
| BuyerBankAccount | string | | Số tài khoản ngân hàng của người mua |
| BuyerBankName | string | | Tên ngân hàng của người mua |
| BuyerIDNumber | string | | Số định danh cá nhân Một chuỗi gồm 12 ký tự dạng số |
| BuyerPassport | string | | Số hộ chiếu Cho phép nhập dạng chuỗi gồm 20 ký tự |
| BuyerBudgetCode | string | | Mã số đơn vị có quan hệ với Ngân sách (gồm 7 ký tự). Khi nhập MSĐVCQHVNS người mua thì bắt buộc nhập Tên đơn vị, Địa chỉ |
| BuyerSalesChannel | string | | Kênh bán hàng, tối đa 255 ký tự |
| BuyerShopName | string | | Tên gian hàng, tối đa 255 ký tự |
| BuyerOrderCode | string | | Mã đơn hàng, tối đa 255 ký tự |
| Dữ liệu về tổng tiền | | | |
| TotalSaleAmountOC | decimal | x | Tổng số tiền bán hàng chưa thuế, chưa chiết khấu - nguyên tệ =Sum(AmountOC, itemType = 1) - Sum(AmountOC, itemType = 3) |
| TotalSaleAmount | decimal | x | Tổng số tiền bán hàng - quy đổi = TotalSaleAmountOC * ExchangeRate |
| TotalDiscountAmountOC | decimal | x | Tổng số tiền chiết khấu - nguyên tệ =Sum(DiscountAmountOC, itemType= 1) + Sum(AmountOC, itemType= 3) |
| TotalDiscountAmount | decimal | x | Tổng số tiền chiết khấu - quy đổi = TotalDiscountAmountOC* ExchangeRate |
| TotalAmountWithoutVATOC | decimal | x | Tổng số tiền chưa bao gồm VAT, đã trừ chiết khấu - nguyên tệ = Sum(AmountWithoutVATOC, itemtype =1) - Sum(AmountWithoutVATOC, itemtype =3) |
| TotalAmountWithoutVAT | decimal | x | Tổng số tiền chưa bao gồm VAT - quy đổi = TotalAmountWithoutVATOC * ExchangRate |
| TotalVATAmountOC | decimal | x | Tổng số tiền thuế - nguyên tệ =Sum(VATAmountOC, itemType = 1) - Sum(VATAmountOC, itemType =3) |
| TotalVATAmount | decimal | x | Tổng số tiền thuế - quy đổi =TotalVATAmountOC * ExchangRate |
| TotalAmountOC | decimal | x | Tổng tiền thanh toán - nguyên tệ = TotalAmountWithoutVATOC + TotalVATAmountOC |
| TotalAmount | decimal | x | Tổng tiền thanh toán - quy đổi = TotalAmountOC * ExchangRate |
| TotalAmountInWords | string | x | Tổng số tiền bằng chữ (không truyền sẽ lấy theo đọc tiền bằng chữ theo tiện ích của MISA) |
| TotalAmountInWordsByENG | string | | Tổng tiền bằng chữ tiếng anh |
| TotalAmountInWordsUnsignNormalVN | string | | Số tiền bằng chữ không dấu |
| | | | |
| Dữ liệu về trường mở rộng | | | |
| CustomField1 | string | | Trường tuỳ chỉnh 1 |
| CustomField2 | string | | Trường tuỳ chỉnh 2 |
| CustomField3 | string | | Trường tuỳ chỉnh 3 |
| CustomField4 | string | | Trường tuỳ chỉnh 4 |
| CustomField5 | string | | Trường tuỳ chỉnh 5 |
| CustomField6 | string | | Trường tuỳ chỉnh 6 |
| CustomField7 | string | | Trường tuỳ chỉnh 7 |
| CustomField8 | string | | Trường tuỳ chỉnh 8 |
| CustomField9 | string | | Trường tuỳ chỉnh 9 |
| CustomField10 | string | | Trường tuỳ chỉnh 10 |
| Dữ liệu về điện/nước (sử dụng với hóa đơn điện nước) - Chỉ sử dụng với hóa đơn đặc thù | | | |
| PeriodName | string | | Kỳ thanh toán (sử dụng với hóa đơn điện/nước) |
| PeriodFromDate | DateTime | | Từ ngày |
| PeriodToDate | DateTime | | Đến ngày |
| NewIndex | decimal | | Chỉ số mới |
| OldIndex | decimal | | Chỉ số cũ |
| AmountOfConsumption | decimal | | Tổng điện tiêu thụ (sử dụng với hóa đơn điện) |
| WaterUsed | decimal | | Tổng số nước thiêu thụ (sử dụng với hóa đơn nước) |
| EnvironmmentFeeRate | decimal | | % Phí bảo vệ môi trường |
| EnvironmmentFeeAmount | decimal | | Tiền phí bảo vệ môi trường |
| ClockInfos | List | | Danh sách đồng hồ |
| Dữ liệu về khách sạn (sử dụng với hóa đơn khách sạn) - Chỉ sử dụng với hóa đơn đặc thù | | | |
| CheckIn | DateTime | | Ngày đến |
| CheckOut | DateTime | | Ngày đi |
| RoomNo | string | | Số phòng |
| ExciseTaxRate | decimal | | thuế suất tiêu thụ đặc biệt |
| ServiceFeeRate | decimal | | Max của ServiceFeeRate ở Details |
| ServiceAmountOC | decimal | | Tổng tiền phí dịch vụ - nguyên tệ |
| ServiceAmount | decimal | | Tổng tiền phí dịch vụ - quy đổi |
| ExciseTaxRate | decimal | | Max của ExciseTaxRate ở Details |
| ExciseTaxAmountOC | decimal | | Tổng tiền thuế TTDB - nguyên tệ |
| ExciseTaxAmount | decimal | | Tổng tiền thuế TTDB - quy đổi |
| AccountObjectIdentificationNumber | string | | Căn cước công dân |
| Dữ liệu về hóa đơn Điều chỉnh/thay thế (chỉ bổ sung nếu phát hành hóa đơn thay thế/ điều chỉnh) | | | |
| ReferenceType | int | x (bắt buộc với hóa đơn điều chỉnh thay thế) | Tính chất hóa đơn 1: thay thế 2: điều chỉnh |
| OrgInvoiceType | int | x (bắt buộc với hóa đơn điều chỉnh thay thế) | Loại hóa đơn bị thay thế/điều chỉnh 1: Hóa đơn NĐ 123 3: Hóa đơn NĐ 51 |
| OrgInvTemplateNo | string | x (bắt buộc với hóa đơn điều chỉnh thay thế) | Mẫu số hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvTemplateNo = 1 (ký hiệu đầu tiên) |
| OrgInvSeries | string | x (bắt buộc với hóa đơn điều chỉnh thay thế) | Ký hiệu hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvSeries = C24MAA (bỏ ký hiệu đầu tiên) |
| OrgInvNo | string | x (bắt buộc với hóa đơn điều chỉnh thay thế) | Số hóa đơn bị thay thế/điều chỉnh |
| OrgInvDate | string | x (bắt buộc với hóa đơn điều chỉnh thay thế) | Ngày hóa đơn bị thay thế/điều chỉnh |
| InvoiceNote | string | | Lý do thay thế/điều chỉnh |
| AdjustReplaceReasonCode | int | x (bắt buộc với hóa đơn điều chỉnh thay thế) | Mã lý do thay thế/ điều chỉnh:[Mã : diễn giải] 1:Điều chỉnh giá trị quyết toán dự án đầu tư khi có sự thay đổi về đơn giá, khối lượng; điều chỉnh giá bán theo quy định của pháp luật chuyên ngành Điểm a.1, khoản 5 Điều 10 Thông tư 91 2:Điều chỉnh giá trị, khối lượng trên cơ sở kết luận của cơ quan nhà nước có thẩm quyền theo quy định của pháp luật có liên quan Điểm a.2, khoản 5 Điều 10 Thông tư 91 3:Điều chỉnh giá bán buôn điện giữa Tập đoàn Điện lực Việt Nam với các Tổng công ty Điện lực và giữa các Tổng công ty Điện lực với các Công ty Điện lực Điểm a.3, khoản 5 Điều 10 Thông tư 91 4:Điều chỉnh do chiết khấu thương mại Điểm b, khoản 5 Điều 10 Thông tư 91 5:Điều chỉnh do trả lại hàng hóa không phải là tài sản thuộc diện phải đăng ký quyền sử dụng, quyền sở hữu theo quy định của pháp luật và tài sản đã được đăng ký theo tên người mua Điểm c.1, khoản 5 Điều 10 Thông tư 91 6:Thay thế do trả lại hàng hóa là tài sản thuộc diện phải đăng ký quyền sử dụng, quyền sở hữu theo quy định của pháp luật và tài sản đã được đăng ký theo tên người mua Điểm c.2, khoản 5 Điều 10 Thông tư 91 7:Điều chỉnh do hoàn phí, giảm phí, giảm hoa hồng môi giới bảo hiểm và các khoản chi để giảm thu khác theo quy định của pháp luật kinh doanh bảo hiểm Điểm c.3, khoản 5 Điều 10 Thông tư 91 8:Điều chỉnh do huỷ hoặc chấm dứt giao dịch và hủy một phần việc cung cấp dịch vụ khi thu tiền trước cho nhiều kỳ Điểm c.4, khoản 5 Điều 10 Thông tư 91 9:Điều chỉnh do hoàn phí của tổ chức tín dụng, tổ chức cung ứng dịch vụ thanh toán không dùng tiền mặt khi thực hiện hoạt động ngân hàng, cung ứng dịch vụ thanh toán không dùng tiền mặt đã lập hóa đơn thu phí dịch vụ Điểm d, khoản 5 Điều 10 Thông tư 91 10:Điều chỉnh đối với dịch vụ viễn thông mà khách hàng sử dụng thẻ trả trước dịch vụ viễn thông di động để thanh toán cho cước dịch vụ trả sau, nhắn tin ủng hộ từ thiện, các dịch vụ viễn thông khác được chấp nhận thanh toán bằng thẻ trả trước dịch vụ viễn thông di động theo quy định của pháp luật và khi bán thẻ cào, hoàn thành cung cấp dịch vụ doanh nghiệp viễn thông Điểm đ, khoản 5 Điều 10 Thông tư 91 11:Điều chỉnh do có sự thay đổi về giá trị bán khí thiên nhiên thực tế do phải quy đổi ra Việt Nam đồng khi thanh toán thực tế Điểm e, khoản 5 Điều 10 Thông tư 91 12:Điều chỉnh đối với hóa đơn đổi, hoàn chứng từ vận chuyển hàng không Điểm d, khoản 1 Điều 10 Thông tư 91 13:Điều chỉnh/thay thế cho hóa đơn đã lập sai Điều 10 Thông tư 91 14:Thay thế hóa đơn điện tử đã lập sai là hóa đơn điện tử từ máy tính tiền Điểm c khoản 1 Điều 10 Thông tư 91 |
| | | | |
| Dữ liệu về Phiếu xuất kho (chỉ bổ sung thêm khi phát hành PXK) - Chỉ sử dụng với hóa đơn là PXK | | | |
| StockOutLegalName | string | | Tên (Tên người xuất hàng) |
| StockOutTaxCode | string | | Mã số thuế (MST người xuất hàng) |
| InternalCommand | string | | Lệnh điều động nội bộ |
| StockOutAddress | string | | Địa chỉ (Địa chỉ kho xuất hàng) |
| TransporterName | string | | Tên người vận chuyển |
| Transport | string | | Phương tiện vận chuyển |
| StockOutFullName | string | | Họ và tên người xuất hàng |
| TransportContractCode | string | | Hợp đồng số (Hợp đồng vận chuyển) |
| StockInLegalName | string | | Tên (Tên người nhận hàng) |
| StockInTaxCode | string | | Mã số thuế (Mã số thuế người nhận hàng) |
| StockInFullName | string | | Họ và tên người nhận hàng |
| StockInAddress | string | | Địa chỉ (Địa chỉ kho nhận hàng) |
| ContractCode | string | | Mã số thuế (MST người xuất hàng) |
| ContractDate | DateTime | | Hợp đồng kinh tế ngày |
| InternalCommandNo | string | | Lệnh điều động số |
| InternalCommandOwner | string | | Lệnh điều động của |
| InternalCommandDate | DateTime | | Lệnh điều động ngày |
| JournalMemo | string | | Về việc |
| StockTotalAmountOC | decimal | | Tổng tiền xuất kho nguyên tệ |
| StockTotalAmount | decimal | | Tổng tiền xuất kho quy đổi |
| Dữ liệu về đối tượng liên quan | | | |
| OriginalInvoiceDetail | List | x | Danh sách hàng hóa (được mô tả theo danh sách bên dưới) |
| TaxRateInfo | List | x (bắt buộc với hóa đơn GTGT) | Danh sách tổng hợp thuế suất (được mô tả theo danh sách bên dưới) |
| OptionUserDefined | OptionUserDefined | x (nếu không truyền sẽ lấy mặc định = 0) | Thông tin thiết lập số thập phân (được mô tả theo danh sách bên dưới) |
| OtherInfo | List | Chỉ sử dụng với hóa đơn đặc thù | Danh sách thông tin khác (được mô tả theo danh sách bên dưới) |
| FeeInfo | List | Chỉ sử dụng với hóa đơn đặc thù | Danh sách phí khác (được mô tả theo danh sách bên dưới) |

**Mô tả đối tượng OriginalInvoiceDetail**

| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| Dữ liệu chung về hàng hóa | | | |
| ItemType | integer | x | Loại hàng hóa 1: Hàng hóa thường 2: Khuyến mại 3: Dòng hàng Chiết khấu thương mại 4: Ghi chú/diễn giải 5: Hàng hóa đặc thù vận tải |
| SortOrder | integer | x | STT của dòng hàng (null với ItemType = 3 hoặc ItemType = 4) (bắt đầu từ 1) |
| LineNumber | integer | x | Vị trí của dòng hàng (bắt đầu từ 1) |
| ItemCode | string | | Mã hàng hóa |
| ItemName | string | x | Tên hàng hóa |
| UnitName | string | | Đơn vị tính |
| ExpiryDate | DateTime | | Hạn sử dụng Định dạng: yyyy-MM-dd |
| ChassisNumber | string | | Số khung |
| EngineNumber | string | | Số máy |
| LicensePlate | string | | Biển kiểm soát (biển số xe) (dùng khi ItemType = 5) |
| LotNo | string | | Số lô |
| Dữ liệu về tiền hàng | | | |
| Quantity | decimal | x | Số lượng |
| UnitPrice | decimal | x | Đơn giá trước thuế, trước chiết khấu |
| AmountOC | decimal | x | Thành tiền trước thuế, trước chiết khấu - nguyên tệ (Quantity*UnitPrice) |
| Amount | decimal | x | Thành tiền trước thuế, trước chiết khấu - quy đổi Amount = AmountOC * ExchangeRate |
| DiscountRate | decimal | x | Tỷ lệ chiết khấu |
| DiscountAmountOC | decimal | x | Tiền chiết khấu - nguyên tệ (AmountOC*DiscountRate/100) |
| DiscountAmount | decimal | x | Tiền chiết khấu - quy đổi DiscountAmount = DiscountAmountOC * ExchangeRate |
| AmountWithoutVATOC | decimal | x | Thành tiền sau chiết khấu - nguyên tệ (AmountOC - DiscountAmountOC) |
| AmountWithoutVAT | decimal | x | Thành tiền sau chiết khấu - quy đổi AmountWithoutVAT = AmountWithoutVATOC * ExchangeRate |
| VATRateName | string | x | Loại thuế suất: KCT: không chịu thuế KKKNT: kê khai nộp thuế KTPVDC: không thuộc phạm vi điều chỉnh của Luật thuế KTGTT: không tính vào giá tính thuế GTGT 0%: thuế suất 0% 5%: thuế suất 5% 8%: thuế suất 8% 10%: thuế suất 10% KHAC:x%: loại thuế suất khác (Ví dụ: KHAC:3.5%) Lưu ý: nếu là dòng ghi chú, diễn giải “ItemType”: 4 thì “VATRateName”: null |
| VATAmountOC | decimal | x | Tiền thuế - nguyên tệ (AmountWithoutVATOC*VATRate/100) |
| VATAmount | decimal | x | Tiền thuế - quy đổi VATAmount = VATAmountOC * ExchangeRate |
| WageAmount | decimal | | Tiền công - quy đổi WageAmount = WageAmountOC * ExchangeRate |
| WageAmountOC | decimal | | Tiền công - nguyên tệ |
| WagePriceAmount | decimal | | Đơn giá công |
| WagePriceDiscountAmount | decimal | | Chiết khấu đơn giá công |
| WageDiscountAmountOC | decimal | | Chiết khấu tiền công - nguyên tệ |
| InWards | decimal | | Thực nhập (dùng với PXK) |
| Dữ liệu về thuế TTDB - Chỉ sử dụng với hóa đơn đặc thù | | | |
| ExciseTaxAmountOC | decimal | | Tiền phí tiêu thụ đặc biệt - nguyên tệ ((AmountOC - DiscountAmountOC + ServiceAmountOC) * ExciseTaxRate)/100 |
| ExciseTaxAmount | decimal | | Tiền phí tiêu thụ đặc biệt - quy đổi ExciseTaxAmount = ExciseTaxAmountOC * ExchangeRate |
| ExciseTaxRate | decimal | | % phí tiêu thụ đặc biệt |
| UnitPriceAfterExciseVAT | decimal | | Đơn giá sau thuế tiêu thụ đặc biệt |
| AmountAfterExciseTaxOC | decimal | | Thành tiền sau thuế tiêu thụ đặc biệt - nguyên tệ |
| AmountAfterExciseTax | decimal | | Thành tiền sau thuế tiêu thụ đặc biệt - quy đổi AmountAfterExciseTax = AmountAfterExciseTaxOC * ExchangeRate |
| Dữ liệu về Phí dịch vụ - Chỉ sử dụng với hóa đơn đặc thù khách sạn | | | |
| ServiceAmountOC | decimal | | Tiền phí phục vụ - nguyên tệ ((AmountOC - DiscountAmountOC) * ServiceFeeRate)/100 |
| ServiceAmount | decimal | | Tiền phí phục vụ - quy đổi ServiceAmount = ServiceAmountOC * ExchangeRate |
| ServiceFeeRate | decimal | | % phí phục vụ |
| Dữ liệu về tình trạng - Đặc thù kinh doanh xe | | | |
| AssetType | int? | x | Loại tài sản 1: ô tô 2: mô tô, xe máy |
| AssetCondition | int? | x | Tình trạng 0: Chưa qua sử dụng 1: Đã qua sử dụng |
| QualityCert | string | | Số giấy chứng nhận chất lượng ATKT và BVMT |
| Brand | string | | Tên nhãn hiệu |
| ManufactureYear | string | | Năm sản xuất |
| RegistryCert | string | | Số phiếu kiểm tra chất lượng xuất xưởng |
| Origin | int | | Xuất xứ (0: Lắp ráp, 1: Nhập khẩu) |
| ManufacturingCountryCode | string | | Mã nước sản xuất (Ví dụ: VN) |
| RegisteredAssetTypeName | string | | Tên loại tài sản đăng ký |
| TradeName | string | | Tên thương mại |
| VehicleModel | string | | Kiểu loại xe |
| EngineSpec | string | | Thể tích làm việc hoặc công suất |
| VehiclePlateNumber | string | | Số biển kiểm soát |
| CustomFieldxDetail | string | | Hỗ trợ trường mở rộng từ CustomField1Detail -> CustomField10Detail |

**Mô tả đối tượng TaxRateInfo**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| VATRateName | string | Loại thuế suất: KCT: không chịu thuế KKKNT: không kê khai nộp thuế KTPVDC: không thuộc phạm vi điều chỉnh của Luật thuế KTGTT: không tính vào giá tính thuế GTGT 0%: thuế suất 0% 5%: thuế suất 5% 8%: thuế suất 8% 10%: thuế suất 10% KHAC:x%: loại thuế suất khác (Ví dụ: KHAC:3.5%) |
| AmountWithoutVATOC | decimal | Tổng tiền trước thuế của dòng hàng =(Sum(AmountWithoutVATOC, itemtype =1) - Sum(AmountWithoutVATOC, itemtype =3)) |
| VATAmountOC | decimal | Tổng tiền thuế của dòng hàng (Sum(VATAmountOC, itemType = 1) - Sum(VATAmountOC, itemType =3)) |

**Mô tả đối tượng khác(OtherInfo + FeeInfo + ClockInfo + OptionUserDefined )**

OtherInfo
| Tên trường | Kiểu dữ liệu | Diễn giải |
| FieldName | string | Tên loại thông tin khác |
| DataType | string | Kiểu dữ liệu |
| FieldValue | string | Dữ liệu |
FeeInfo (phí khác)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| FeeName | string | Tên loại phí |
| FeeAmountOC | decimal | Tiền phí |
ClockInfo (thông tin về đồng hồ nước)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| ClockOrder | int | STT dòng mặt hàng (bắt đầu từ 1) |
| ClockCode | string | Mã đồng hồ |
| ClockSeri | string | Seri đồng hồ |
| LastIndex | decimal | Chỉ số mới |
| FirstIndex | decimal | Chỉ số cũ |
| Coefficient | decimal | Hệ số của đồng hồ |
| RefuelerNo | string | Xe tra nạp |
| LotNo | string | Số lô với hóa đơn thuốc |
| StartMeter | decimal | Số công tơ đầu |
| EndMeter | decimal | Số công tơ cuối |
| Temperature | decimal | Nhiệt độ |
| Density | decimal | Tỉ trọng |
| Gallon | decimal | Gallon |
| Liters | decimal | Số lít |
| ClockStatus | int | Trạng thái của đồng hồ (1 là thay mới đồng hồ => truyền thêm thông tin đồng hồ cũ vào các trường có Old) |
| ClockCodeOld | string | Mã đồng hồ cũ |
| ClockSeriOld | string | Seri đồng hồ cũ |
| LastIndexOld | decimal | Chỉ số mới của đồng hồ cũ |
| FirstIndexOld | decimal | Chỉ số cũ của đồng hồ cũ |
| CoefficientOld | decimal | Hệ số của đồng hồ cũ |
OptionUserDefined (thiết lập người dùng - hiển thị thập phân của tiền)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| MainCurrency | string | Mặc định luôn là VND |
| QuantityDecimalDigits | string | Số chữ số thập phân của số lượng |
| UnitPriceOCDecimalDigits | string | Số chữ số thập phân của đơn giá - nguyên tệ |
| UnitPriceDecimalDigits | string | Số chữ số thập phân của đơn giá - quy đổi |
| AmountOCDecimalDigits | string | Số chữ số thập phân của các loại dữ liệu tiền - nguyên tệ |
| AmountDecimalDigits | string | Số chữ số thập phân của các loại tiền sau tính toán - quy đổi |
| CoefficientDecimalDigits | string | Số chữ số thập phân của loại phần trăm |
| ExchangRateDecimalDigits | string | Số chữ số thập phân của tỷ giá |

**Body ví dụ**
```json
{
  "SignType": 2,
  "InvoiceData": [
    {
      "RefID": "ORDER-001",
      "InvSeries": "1C23TYY",
      "InvTemplateNo": "01GTKT0/001",
      "InvDate": "2026-06-11",
      "CurrencyCode": "VND",
      "IsInvoiceSummary": false,
      "PaymentMethodName": "TM/CK",
      "BuyerLegalName": "Công ty TNHH ABC",
      "BuyerTaxCode": "0101234567",
      "BuyerAddress": "123 Nguyễn Huệ, Q1, TP.HCM",
      "BuyerFullName": "Nguyễn Văn A",
      "BuyerEmail": "abc@example.com",
      "TotalSaleAmountOC": 10000000,
      "TotalAmountWithoutVATOC": 10000000,
      "TotalVATAmountOC": 1000000,
      "TotalAmountOC": 11000000,
      "TotalAmountInWords": "Mười một triệu đồng",
      "OriginalInvoiceDetail": [
        {
          "ItemType": 1,
          "SortOrder": 1,
          "LineNumber": 1,
          "ItemName": "Sản phẩm A",
          "ItemCode": "SP001",
          "UnitName": "Cái",
          "Quantity": 10,
          "UnitPrice": 1000000,
          "AmountOC": 10000000,
          "DiscountRate": 0,
          "DiscountAmountOC": 0,
          "AmountWithoutVATOC": 10000000,
          "VATRateName": "10%",
          "VATAmountOC": 1000000
        }
      ],
      "TaxRateInfo": [
        {
          "VATRateName": "10%",
          "AmountWithoutVATOC": 10000000,
          "VATAmountOC": 1000000
        }
      ]
    }
  ]
}
```

### Phát hành hóa đơn — Xem HĐ trước phát hành

`POST /invoice/unpublishview`  (item=postinvoiceunpublishview)

API tạo link xem trước hóa đơn. Gửi dữ liệu hóa đơn đầy đủ để nhận về URL xem trước hóa đơn.
Quan trọng: Link xem trước có thời hạn 5 phút, hết hạn phải gọi lại API để lấy link mới.
Bước này là optional nhưng được khuyến nghị để kiểm tra nội dung, định dạng, tránh sai sót dẫn đến phát hành sai thông tin số liệu trên hóa đơn.


**Query**

- `Item đối tượng InvoiceData` (InvoiceData) **bắt buộc** — Item object đối tượng invoiceData

**Response**

- `Success` (bool)  — true = thành công.
- `Data` (string)  — Link xem trước hóa đơn _vd: https://download.meinvoice.vn/tra-cuu/downloadhandler.ashx?type=pdf&code=1e86cdae-af90-4681-8e3c-c1e4fd158154&Viewer=1&ext=DWG9596A_
- `ErrorCode` (string)  — Mã lỗi nếu có.
- `Errors` (string[])  — Chi tiết lỗi.

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_

**Mô tả đối tượng**

InvoiceData (Dữ liệu hóa đơn)
| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| Dữ liệu chung | | | |
| RefID | guid | x | Mã tham chiếu của hóa đơn (check trùng hóa đơn theo key này, lưu lại để xử lý nghiệp vụ về sau, MISA kiến nghị định danh mã này theo từng đơn hàng phát sinh) |
| InvSeries | string | x | Ký hiệu hóa đơn |
| InvDate | string | x | Ngày phát hành hóa đơn (định dạng yyyy-MM-dd) |
| CurrencyCode | string | | Mã tiền tệ (mặc định VND) |
| ExchangeRate | decimal | | Tỷ giá (mặc định 1) |
| PaymentMethodName | string | x | Hình thức thanh toán (mặc định TM/CK) |
| IsInvoiceSummary | boolean | x | True: nếu hóa đơn gửi theo bảng tổng hợp (đối với hóa đơn không mã, lấy từ api template) mặc định false |
| IsSendEmail | bool | | Có gửi email khi phát hành thành công không (Chỉ thực hiện gửi ở Product) |
| ReceiverName | string | | Tên người nhận email |
| ReceiverEmail | string | | Địa chỉ nhận email, phân tách bởi dấu ; (chấm phảy) - Tối đa 255 ký tự |
| SellerShopCode | string | | Mã cửa hàng |
| SellerShopName | string | | Tên cửa hàng |
| Dữ liệu về người mua | | | |
| BuyerCode | string | | Mã của người mua |
| BuyerLegalName | string | x (nếu có BuyerTaxCode) | Tên đơn vị |
| BuyerTaxCode | string | | Mã số thuế của người mua |
| BuyerAddress | string | x (nếu có BuyerTaxCode) | Địa chỉ của người mua |
| BuyerFullName | string | | Họ và tên của người mua |
| BuyerPhoneNumber | string | | Số điện thoại của người mua |
| BuyerEmail | string | | Email của người mua (chỉ được phép 1 email) |
| BuyerBankAccount | string | | Số tài khoản ngân hàng của người mua |
| BuyerBankName | string | | Tên ngân hàng của người mua |
| BuyerIDNumber | string | | Số định danh cá nhân Một chuỗi gồm 12 ký tự dạng số, không validate theo cấu trúc chi tiết , Không bắt buộc (Chỉ sử dụng ở ND70) |
| BuyerPassport | string | | Số hộ chiếu Cho phép nhập dạng chuỗi gồm 20 ký tự (Chỉ sử dụng ở ND70) |
| BuyerBudgetCode | string | | Mã số đơn vị có quan hệ với Ngân sách (gồm 7 ký tự). Khi nhập MSĐVCQHVNS người mua thì bắt buộc nhập Tên đơn vị, Địa chỉ (Chỉ sử dụng ở ND70) |
| BuyerSalesChannel | string | | Kênh bán hàng, tối đa 255 ký tự |
| BuyerShopName | string | | Tên gian hàng, tối đa 255 ký tự |
| BuyerOrderCode | string | | Mã đơn hàng, tối đa 255 ký tự |
| Dữ liệu về tổng tiền | | | |
| TotalSaleAmountOC | decimal | x | Tổng số tiền bán hàng chưa thuế, chưa chiết khấu - nguyên tệ =Sum(AmountOC, itemType = 1) - Sum(AmountOC, itemType = 3) |
| TotalSaleAmount | decimal | x | Tổng số tiền bán hàng - quy đổi = TotalSaleAmountOC * ExchangeRate |
| TotalDiscountAmountOC | decimal | x | Tổng số tiền chiết khấu - nguyên tệ =Sum(DiscountAmountOC, itemType= 1) + Sum(AmountOC, itemType= 3) |
| TotalDiscountAmount | decimal | x | Tổng số tiền chiết khấu - quy đổi = TotalDiscountAmountOC* ExchangeRate |
| TotalAmountWithoutVATOC | decimal | x | Tổng số tiền chưa bao gồm VAT, đã trừ chiết khấu - nguyên tệ = Sum(AmountWithoutVATOC, itemtype =1) - Sum(AmountWithoutVATOC, itemtype =3) |
| TotalAmountWithoutVAT | decimal | x | Tổng số tiền chưa bao gồm VAT - quy đổi = TotalAmountWithoutVATOC * ExchangRate |
| TotalVATAmountOC | decimal | x | Tổng số tiền thuế - nguyên tệ =Sum(VATAmountOC, itemType = 1) - Sum(VATAmountOC, itemType =3) |
| TotalVATAmount | decimal | x | Tổng số tiền thuế - quy đổi =TotalVATAmountOC * ExchangRate |
| TotalAmountOC | decimal | x | Tổng tiền thanh toán - nguyên tệ = TotalAmountWithoutVATOC + TotalVATAmountOC |
| TotalAmount | decimal | x | Tổng tiền thanh toán - quy đổi = TotalAmountOC * ExchangRate |
| TotalAmountInWords | string | x | Tổng số tiền bằng chữ (không truyền sẽ lấy theo đọc tiền bằng chữ do MISA quy định) |
| TotalAmountInWordsByENG | string | | Tổng tiền bằng chữ tiếng anh |
| TotalAmountInWordsUnsignNormalVN | string | | Số tiền bằng chữ không dấu |
| | | | |
| Dữ liệu về trường mở rộng | | | |
| CustomField1 | string | | Trường tuỳ chỉnh 1 |
| CustomField2 | string | | Trường tuỳ chỉnh 2 |
| CustomField3 | string | | Trường tuỳ chỉnh 3 |
| CustomField4 | string | | Trường tuỳ chỉnh 4 |
| CustomField5 | string | | Trường tuỳ chỉnh 5 |
| CustomField6 | string | | Trường tuỳ chỉnh 6 |
| CustomField7 | string | | Trường tuỳ chỉnh 7 |
| CustomField8 | string | | Trường tuỳ chỉnh 8 |
| CustomField9 | string | | Trường tuỳ chỉnh 9 |
| CustomField10 | string | | Trường tuỳ chỉnh 10 |
| Dữ liệu về điện/nước (sử dụng với hóa đơn điện nước) - Chỉ sử dụng với hóa đơn đặc thù | | | |
| PeriodName | string | | Kỳ thanh toán (sử dụng với hóa đơn điện/nước) |
| PeriodFromDate | DateTime | | Từ ngày |
| PeriodToDate | DateTime | | Đến ngày |
| NewIndex | decimal | | Chỉ số mới |
| OldIndex | decimal | | Chỉ số cũ |
| AmountOfConsumption | decimal | | Tổng điện tiêu thụ (sử dụng với hóa đơn điện) |
| WaterUsed | decimal | | Tổng số nước thiêu thụ (sử dụng với hóa đơn nước) |
| EnvironmmentFeeRate | decimal | | % Phí bảo vệ môi trường |
| EnvironmmentFeeAmount | decimal | | Tiền phí bảo vệ môi trường |
| ClockInfos | List | | Danh sách đồng hồ |
| Dữ liệu về khách sạn (sử dụng với hóa đơn khách sạn) - Chỉ sử dụng với hóa đơn đặc thù | | | |
| CheckIn | DateTime | | Ngày đến |
| CheckOut | DateTime | | Ngày đi |
| ExciseTaxRate | decimal | | thuế suất tiêu thụ đặc biệt |
| ServiceFeeRate | decimal | | Max của ServiceFeeRate ở Details |
| ServiceAmountOC | decimal | | Tổng tiền phí dịch vụ - nguyên tệ |
| ServiceAmount | decimal | | Tổng tiền phí dịch vụ - quy đổi |
| ExciseTaxRate | decimal | | Max của ExciseTaxRate ở Details |
| ExciseTaxAmountOC | decimal | | Tổng tiền thuế TTDB - nguyên tệ |
| ExciseTaxAmount | decimal | | Tổng tiền thuế TTDB - quy đổi |
| AccountObjectIdentificationNumber | string | | Căn cước công dân |
| Dữ liệu về hóa đơn Điều chỉnh/thay thế (chỉ bổ sung nếu phát hành hóa đơn thay thế/ điều chỉnh) | | | |
| ReferenceType | int | | Tính chất hóa đơn 1: thay thế 2: điều chỉnh |
| OrgInvoiceType | int | | Loại hóa đơn bị thay thế/điều chỉnh 1: Hóa đơn NĐ 123 3: Hóa đơn NĐ 51 |
| OrgInvTemplateNo | string | | Mẫu số hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvTemplateNo = 1 (ký hiệu đầu tiên) |
| OrgInvSeries | string | | Ký hiệu hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvSeries = C24MAA (bỏ ký hiệu đầu tiên) |
| OrgInvNo | string | | Số hóa đơn bị thay thế/điều chỉnh |
| OrgInvDate | string | | Ngày hóa đơn bị thay thế/điều chỉnh |
| InvoiceNote | string | | Lý do thay thế/điều chỉnh |
| Dữ liệu về Phiếu xuất kho (chỉ bổ sung thêm khi phát hành PXK) - Chỉ sử dụng với hóa đơn là PXK | | | |
| StockOutLegalName | string | | Tên (Tên người xuất hàng) |
| StockOutTaxCode | string | | Mã số thuế (MST người xuất hàng) |
| InternalCommand | string | | Lệnh điều động nội bộ |
| StockOutAddress | string | | Địa chỉ (Địa chỉ kho xuất hàng) |
| TransporterName | string | | Tên người vận chuyển |
| Transport | string | | Phương tiện vận chuyển |
| StockOutFullName | string | | Họ và tên người xuất hàng |
| TransportContractCode | string | | Hợp đồng số (Hợp đồng vận chuyển) |
| StockInLegalName | string | | Tên (Tên người nhận hàng) |
| StockInTaxCode | string | | Mã số thuế (Mã số thuế người nhận hàng) |
| StockInFullName | string | | Họ và tên người nhận hàng |
| StockInAddress | string | | Địa chỉ (Địa chỉ kho nhận hàng) |
| ContractCode | string | | Mã số thuế (MST người xuất hàng) |
| ContractDate | DateTime | | Hợp đồng kinh tế ngày |
| InternalCommandNo | string | | Lệnh điều động số |
| InternalCommandOwner | string | | Lệnh điều động của |
| InternalCommandDate | DateTime | | Lệnh điều động ngày |
| JournalMemo | string | | Về việc |
| StockTotalAmountOC | decimal | | Tổng tiền xuất kho nguyên tệ |
| StockTotalAmount | decimal | | Tổng tiền xuất kho quy đổi |
| Dữ liệu về đối tượng liên quan | | | |
| OriginalInvoiceDetail | List | x | Danh sách hàng hóa (được mô tả theo danh sách bên dưới) |
| TaxRateInfo | List | x (bắt buộc với hóa đơn GTGT) | Danh sách tổng hợp thuế suất (được mô tả theo danh sách bên dưới) |
| OptionUserDefined | OptionUserDefined | x (nếu không truyền sẽ lấy mặc định = 0) | Thông tin thiết lập số thập phân (được mô tả theo danh sách bên dưới) |
| OtherInfo | List | Chỉ sử dụng với hóa đơn đặc thù | Danh sách thông tin khác (được mô tả theo danh sách bên dưới) |
| FeeInfo | List | Chỉ sử dụng với hóa đơn đặc thù | Danh sách phí khác (được mô tả theo danh sách bên dưới) |

**Mô tả đối tượng**

OriginalInvoiceDetail (dữ liệu dòng hàng hóa, dịch vụ)
| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| Dữ liệu chung về hàng hóa | | | |
| ItemType | integer | x | Loại hàng hóa 1: Hàng hóa thường 2: Khuyến mại 3: Dòng hàng Chiết khấu thương mại 4: Ghi chú/diễn giải 5: Hàng hóa đặc thù vận tải |
| SortOrder | integer | x | STT của dòng hàng (null với ItemType = 3 hoặc ItemType = 4) (bắt đầu từ 1) |
| LineNumber | integer | x | Vị trí của dòng hàng (bắt đầu từ 1) |
| ItemCode | string | | Mã hàng hóa |
| ItemName | string | x | Tên hàng hóa |
| UnitName | string | | Đơn vị tính |
| ExpiryDate | DateTime | | Hạn sử dụng Định dạng: yyyy-MM-dd |
| ChassisNumber | string | | Số khung |
| EngineNumber | string | | Số máy |
| LicensePlate | string | | Biển kiểm soát (biển số xe) (dùng khi ItemType = 5) |
| LotNo | string | | Số lô |
| Dữ liệu về tiền hàng | | | |
| Quantity | decimal | x | Số lượng |
| UnitPrice | decimal | x | Đơn giá trước thuế, trước chiết khấu |
| AmountOC | decimal | x | Thành tiền trước thuế, trước chiết khấu - nguyên tệ (Quantity*UnitPrice) |
| Amount | decimal | x | Thành tiền trước thuế, trước chiết khấu - quy đổi Amount = AmountOC * ExchangeRate |
| DiscountRate | decimal | x | Tỷ lệ chiết khấu |
| DiscountAmountOC | decimal | x | Tiền chiết khấu - nguyên tệ (AmountOC*DiscountRate/100) |
| DiscountAmount | decimal | x | Tiền chiết khấu - quy đổi DiscountAmount = DiscountAmountOC * ExchangeRate |
| AmountWithoutVATOC | decimal | x | Thành tiền sau chiết khấu - nguyên tệ (AmountOC - DiscountAmountOC) |
| AmountWithoutVAT | decimal | x | Thành tiền sau chiết khấu - quy đổi AmountWithoutVAT = AmountWithoutVATOC * ExchangeRate |
| VATRateName | string | x | Loại thuế suất: KCT: không chịu thuế KKKNT: kê khai nộp thuế 0%: thuế suất 0% 5%: thuế suất 5% 8%: thuế suất 8% 10%: thuế suất 10% KHAC:x%: loại thuế suất khác (Ví dụ: KHAC:3.5%) Lưu ý: nếu là dòng ghi chú, diễn giải “ItemType”: 4 thì “VATRateName”: null |
| VATAmountOC | decimal | x | Tiền thuế - nguyên tệ (AmountWithoutVATOC*VATRate/100) |
| VATAmount | decimal | x | Tiền thuế - quy đổi VATAmount = VATAmountOC * ExchangeRate |
| WageAmount | decimal | | Tiền công - quy đổi WageAmount = WageAmountOC * ExchangeRate |
| WageAmountOC | decimal | | Tiền công - nguyên tệ |
| WagePriceAmount | decimal | | Đơn giá công |
| WagePriceDiscountAmount | decimal | | Chiết khấu đơn giá công |
| WageDiscountAmountOC | decimal | | Chiết khấu tiền công - nguyên tệ |
| InWards | decimal | | Thực nhập (dùng với PXK) |
| Dữ liệu về thuế TTDB - Chỉ sử dụng với hóa đơn đặc thù | | | |
| ExciseTaxAmountOC | decimal | | Tiền phí tiêu thụ đặc biệt - nguyên tệ ((AmountOC - DiscountAmountOC + ServiceAmountOC) * ExciseTaxRate)/100 |
| ExciseTaxAmount | decimal | | Tiền phí tiêu thụ đặc biệt - quy đổi ExciseTaxAmount = ExciseTaxAmountOC * ExchangeRate |
| ExciseTaxRate | decimal | | % phí tiêu thụ đặc biệt |
| UnitPriceAfterExciseVAT | decimal | | Đơn giá sau thuế tiêu thụ đặc biệt |
| AmountAfterExciseTaxOC | decimal | | Thành tiền sau thuế tiêu thụ đặc biệt - nguyên tệ |
| AmountAfterExciseTax | decimal | | Thành tiền sau thuế tiêu thụ đặc biệt - quy đổi AmountAfterExciseTax = AmountAfterExciseTaxOC * ExchangeRate |
| Dữ liệu về Phí dịch vụ - Chỉ sử dụng với hóa đơn đặc thù khách sạn | | | |
| ServiceAmountOC | decimal | | Tiền phí phục vụ - nguyên tệ ((AmountOC - DiscountAmountOC) * ServiceFeeRate)/100 |
| ServiceAmount | decimal | | Tiền phí phục vụ - quy đổi ServiceAmount = ServiceAmountOC * ExchangeRate |
| ServiceFeeRate | decimal | | % phí phục vụ |

**MÔ TẢ ĐỐI TƯƠNG**

TaxRateInfo (tổng hợp thuế suất)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| VATRateName | string | Loại thuế suất: KCT: không chịu thuế KKKNT: không kê khai nộp thuế 0%: thuế suất 0% 5%: thuế suất 5% 8%: thuế suất 8% 10%: thuế suất 10% KHAC:x%: loại thuế suất khác (Ví dụ: KHAC:3.5%) |
| AmountWithoutVATOC | decimal | Tổng tiền trước thuế của dòng hàng =(Sum(AmountWithoutVATOC, itemtype =1) - Sum(AmountWithoutVATOC, itemtype =3)) |
| VATAmountOC | decimal | Tổng tiền thuế của dòng hàng (Sum(VATAmountOC, itemType = 1) - Sum(VATAmountOC, itemType =3)) |

**MÔ TẢ ĐỐI TƯỢNG**

FeeInfo + ClockInfo +O ptionUserDefined + OtherInfo 
I. FeeInfo (phí khác)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| FeeName | string | Tên loại phí |
| FeeAmountOC | decimal | Tiền phí |
II. ClockInfo (thông tin về đồng hồ nước)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| ClockOrder | int | STT dòng mặt hàng (bắt đầu từ 1) |
| ClockCode | string | Mã đồng hồ |
| ClockSeri | string | Seri đồng hồ |
| LastIndex | decimal | Chỉ số mới |
| FirstIndex | decimal | Chỉ số cũ |
| Coefficient | decimal | Hệ số của đồng hồ |
| RefuelerNo | string | Xe tra nạp |
| LotNo | string | Số lô với hóa đơn thuốc |
| StartMeter | decimal | Số công tơ đầu |
| EndMeter | decimal | Số công tơ cuối |
| Temperature | decimal | Nhiệt độ |
| Density | decimal | Tỉ trọng |
| Gallon | decimal | Gallon |
| Liters | decimal | Số lít |
| ClockStatus | int | Trạng thái của đồng hồ (1 là thay mới đồng hồ => truyền thêm thông tin đồng hồ cũ vào các trường có Old) |
| ClockCodeOld | string | Mã đồng hồ cũ |
| ClockSeriOld | string | Seri đồng hồ cũ |
| LastIndexOld | decimal | Chỉ số mới của đồng hồ cũ |
| FirstIndexOld | decimal | Chỉ số cũ của đồng hồ cũ |
| CoefficientOld | decimal | Hệ số của đồng hồ cũ |
III. OptionUserDefined (thiết lập người dùng - hiển thị thập phân của tiền)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| MainCurrency | string | Mặc định luôn là VND |
| QuantityDecimalDigits | string | Số chữ số thập phân của số lượng |
| UnitPriceOCDecimalDigits | string | Số chữ số thập phân của đơn giá - nguyên tệ |
| UnitPriceDecimalDigits | string | Số chữ số thập phân của đơn giá - quy đổi |
| AmountOCDecimalDigits | string | Số chữ số thập phân của các loại dữ liệu tiền - nguyên tệ |
| AmountDecimalDigits | string | Số chữ số thập phân của các loại tiền sau tính toán - quy đổi |
| CoefficientDecimalDigits | string | Số chữ số thập phân của loại phần trăm |
| ExchangRateDecimalDigits | string | Số chữ số thập phân của tỷ giá |
IV. OtherInfo (thông tin khác)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| FieldName | string | Tên loại thông tin khác |
| DataType | string | Kiểu dữ liệu |
| FieldValue | string | Dữ liệu |

**Body ví dụ**
```json
{
    "RefID": "366-adjust-INV/2025/00022",
    "InvSeries": "1C26MAA",
    "InvDate": "2026-06-29",
    "CurrencyCode": "VND",
    "ExchangeRate": 1.0,
    "PaymentMethodName": "TM/CK",
    "IsInvoiceSummary": false,
    "IsSendEmail": false,
    "ReceiverName": "",
    "ReceiverEmail": "",
    "BuyerLegalName": "Công ty cổ phần MISA",
    "BuyerTaxCode": "0101243150",
    "BuyerAddress": "Tầng 9, tòa nhà Technosoft, phố Duy Tân, phường Cầu Giấy, TP.Hà Nội",
    "BuyerCode": "",
    "BuyerPhoneNumber": "",
    "BuyerEmail": "",
    "BuyerFullName": "",
    "BuyerBankName": "",
    "BuyerBankAccount": "",
    "BuyerBudgetCode": "",
    "TotalSaleAmountOC": 52493333.0,
    "TotalSaleAmount": 52493333.0,
    "TotalAmountWithoutVATOC": 52493333,
    "TotalAmountWithoutVAT": 52493333,
    "DiscountRate": 0,
    "TotalVATAmountOC": 4199467.0,
    "TotalVATAmount": 4199467.0,
    "TotalAmountOC": 56692800.0,
    "TotalAmount": 56692800.0,
    "TotalDiscountAmountOC": 0.0,
    "TotalDiscountAmount": 0.0,
    "TotalAmountInWords": "Năm mươi sáu triệu sáu trăm chín mươi hai nghìn tám trăm đồng",
    "OptionUserDefined": {
        "MainCurrency": "VND",
        "QuantityDecimalDigits": "2",
        "UnitPriceOCDecimalDigits": "4",
        "UnitPriceDecimalDigits": "4",
        "AmountOCDecimalDigits": "0",
        "AmountDecimalDigits": "0",
        "CoefficientDecimalDigits": "0",
        "ExchangRateDecimalDigits": "0"
    },
    "OriginalInvoiceDetail": [
        {
            "ItemType": 1,
            "LineNumber": 1,
            "SortOrder": 1,
            "ItemCode": "100038",
            "ItemName": "Duo-Fem",
            "UnitName": "Hộp",
            "Quantity": 10.0,
            "UnitPrice": 304888.9,
            "AmountOC": 3048889.0,
            "Amount": 3048889.0,
            "DiscountRate": 0.0,
            "DiscountAmountOC": 0.0,
            "DiscountAmount": 0.0,
            "AmountWithoutVATOC": 3048889,
            "AmountWithoutVAT": 3048889,
            "VATRateName": "8%",
            "VATAmountOC": 243911.0,
            "VATAmount": 243911.0,
            "CustomField1Detail": ""
        },
        {
            "ItemType": 1,
            "LineNumber": 2,
            "SortOrder": 2,
            "ItemCode": "100042",
            "ItemName": "Femifortil",
            "UnitName": "Hộp",
            "Quantity": 100.0,
            "UnitPrice": 494444.44,
            "AmountOC": 49444444.0,
            "Amount": 49444444.0,
            "DiscountRate": 0.0,
            "DiscountAmountOC": 0.0,
            "DiscountAmount": 0.0,
            "AmountWithoutVATOC": 49444444,
            "AmountWithoutVAT": 49444444,
            "VATRateName": "8%",
            "VATAmountOC": 3955556.0,
            "VATAmount": 3955556.0,
            "CustomField1Detail": ""
        }
    ],
    "TaxRateInfo": [
        {
            "VATRateName": "8%",
            "AmountWithoutVATOC": 52493333,
            "VATAmountOC": 4199467.0
        }
    ]
}
```

## Phát hành hóa đơn ký bằng USB Token/File

### Phát hành hóa đơn ký bằng USB Token/File — Tạo XML hóa đơn

`POST /invoice/publishing/token`  (item=postinvoicepublishingtoken)

đây là Mô tả Bước 1: gọi API tạo XML thô.
API phát hành hóa đơn điện tử với dữ liệu đầy đủ (InvoiceData) trong một lần gọi.
Luồng ký bằng USB Token (SignType: 1):
- Lấy token (POST /invoice/token) — token hạn 14 ngày, tái sử dụng
- Lấy danh sách mẫu (GET /invoice/templates) — kiểm tra InvSeries/InvTemplateNo hợp lệ
- (Optional) Xem trước hóa đơn (POST /invoice/unpublishview) — link tồn tại 5 phút
- POST endpoint này với SignType và InvoiceData[]
- Ký số qua tool ký số đọc USB ở mạng local
- Phát hành hóa đơn sau ký số
- Kiểm tra publishInvoiceResult[].ErrorCode — null = thành công
- Lưu TransactionID để tra cứu sauQuy tắc: Xử lý request tuần tự theo từng ký hiệu hóa đơn. Tối đa 30 hóa đơn/request. Tối đa 400 dòng/hóa đơn. RefID phải unique.
Luồng xử lý: Tạo XML thô -> Ký số XML thô -> Phát hành XML đã ký số
Lưu ý: bước này chỉ tạo ra XML thô, chưa được ký số, chưa được phát hành, nên không có giá trị pháp lý, chưa lên hệ thống hóa đơn của MISA


**Query**

- `SignType` (int) **bắt buộc** — Loại ký số _vd: 1_
- `InvoiceData` (object) **bắt buộc** — Danh sách invoiceData _vd: [{invoiceData}]_
- `PublishInvoiceData` (object)  — NULL

**Response**

- `success` (bool)  — Trạng thái của request
- `errorCode` (string)  — mã lỗi nếu có
- `descriptionErrorCode` (string)  — mô tả mã lỗi
- `createInvoiceResult` (string)  — [Danh sách XML được tạo]
- `publishInvoiceResult` (string)  — NULL

**Header**

- `Content-Type` (string)  — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string) **bắt buộc** — ClientID cấp khi đăng ký subscription MeInvoice trên Developer Portal. _vd: ClientID cấp khi đăng ký subscription MeInvoice trên Developer Portal._

**Mô tả đối tượng InvoiceData**

InvoiceData (Dữ liệu hóa đơn)
| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| Dữ liệu chung | | | |
| RefID | guid | x | Mã tham chiếu của hóa đơn (check trùng hóa đơn theo key này, lưu lại để xử lý nghiệp vụ về sau, MISA kiến nghị định danh mã này theo từng đơn hàng phát sinh) |
| InvSeries | string | x | Ký hiệu hóa đơn |
| InvDate | string | x | Ngày phát hành hóa đơn (định dạng yyyy-MM-dd) |
| CurrencyCode | string | | Mã tiền tệ (mặc định VND) |
| ExchangeRate | decimal | | Tỷ giá (mặc định 1) |
| PaymentMethodName | string | x | Hình thức thanh toán (mặc định TM/CK) |
| IsInvoiceSummary | boolean | x | True: nếu hóa đơn gửi theo bảng tổng hợp (đối với hóa đơn không mã, lấy từ api template) mặc định false |
| IsSendEmail | bool | | Có gửi email khi phát hành thành công không (Chỉ thực hiện gửi ở Product) |
| ReceiverName | string | | Tên người nhận email |
| ReceiverEmail | string | | Địa chỉ nhận email, phân tách bởi dấu ; (chấm phảy) - Tối đa 255 ký tự |
| SellerShopCode | string | | Mã cửa hàng |
| SellerShopName | string | | Tên cửa hàng |
| Dữ liệu về người mua | | | |
| BuyerCode | string | | Mã của người mua |
| BuyerLegalName | string | x (nếu có BuyerTaxCode) | Tên đơn vị |
| BuyerTaxCode | string | | Mã số thuế của người mua |
| BuyerAddress | string | x (nếu có BuyerTaxCode) | Địa chỉ của người mua |
| BuyerFullName | string | | Họ và tên của người mua |
| BuyerPhoneNumber | string | | Số điện thoại của người mua |
| BuyerEmail | string | | Email của người mua (chỉ được phép 1 email) |
| BuyerBankAccount | string | | Số tài khoản ngân hàng của người mua |
| BuyerBankName | string | | Tên ngân hàng của người mua |
| BuyerIDNumber | string | | Số định danh cá nhân Một chuỗi gồm 12 ký tự dạng số, không validate theo cấu trúc chi tiết , Không bắt buộc (Chỉ sử dụng ở ND70) |
| BuyerPassport | string | | Số hộ chiếu Cho phép nhập dạng chuỗi gồm 20 ký tự (Chỉ sử dụng ở ND70) |
| BuyerBudgetCode | string | | Mã số đơn vị có quan hệ với Ngân sách (gồm 7 ký tự). Khi nhập MSĐVCQHVNS người mua thì bắt buộc nhập Tên đơn vị, Địa chỉ (Chỉ sử dụng ở ND70) |
| BuyerSalesChannel | string | | Kênh bán hàng, tối đa 255 ký tự |
| BuyerShopName | string | | Tên gian hàng, tối đa 255 ký tự |
| BuyerOrderCode | string | | Mã đơn hàng, tối đa 255 ký tự |
| Dữ liệu về tổng tiền | | | |
| TotalSaleAmountOC | decimal | x | Tổng số tiền bán hàng chưa thuế, chưa chiết khấu - nguyên tệ =Sum(AmountOC, itemType = 1) - Sum(AmountOC, itemType = 3) |
| TotalSaleAmount | decimal | x | Tổng số tiền bán hàng - quy đổi = TotalSaleAmountOC * ExchangeRate |
| TotalDiscountAmountOC | decimal | x | Tổng số tiền chiết khấu - nguyên tệ =Sum(DiscountAmountOC, itemType= 1) + Sum(AmountOC, itemType= 3) |
| TotalDiscountAmount | decimal | x | Tổng số tiền chiết khấu - quy đổi = TotalDiscountAmountOC* ExchangeRate |
| TotalAmountWithoutVATOC | decimal | x | Tổng số tiền chưa bao gồm VAT, đã trừ chiết khấu - nguyên tệ = Sum(AmountWithoutVATOC, itemtype =1) - Sum(AmountWithoutVATOC, itemtype =3) |
| TotalAmountWithoutVAT | decimal | x | Tổng số tiền chưa bao gồm VAT - quy đổi = TotalAmountWithoutVATOC * ExchangRate |
| TotalVATAmountOC | decimal | x | Tổng số tiền thuế - nguyên tệ =Sum(VATAmountOC, itemType = 1) - Sum(VATAmountOC, itemType =3) |
| TotalVATAmount | decimal | x | Tổng số tiền thuế - quy đổi =TotalVATAmountOC * ExchangRate |
| TotalAmountOC | decimal | x | Tổng tiền thanh toán - nguyên tệ = TotalAmountWithoutVATOC + TotalVATAmountOC |
| TotalAmount | decimal | x | Tổng tiền thanh toán - quy đổi = TotalAmountOC * ExchangRate |
| TotalAmountInWords | string | x | Tổng số tiền bằng chữ (không truyền sẽ lấy theo đọc tiền bằng chữ do MISA quy định) |
| TotalAmountInWordsByENG | string | | Tổng tiền bằng chữ tiếng anh |
| TotalAmountInWordsUnsignNormalVN | string | | Số tiền bằng chữ không dấu |
| | | | |
| Dữ liệu về trường mở rộng | | | |
| CustomField1 | string | | Trường tuỳ chỉnh 1 |
| CustomField2 | string | | Trường tuỳ chỉnh 2 |
| CustomField3 | string | | Trường tuỳ chỉnh 3 |
| CustomField4 | string | | Trường tuỳ chỉnh 4 |
| CustomField5 | string | | Trường tuỳ chỉnh 5 |
| CustomField6 | string | | Trường tuỳ chỉnh 6 |
| CustomField7 | string | | Trường tuỳ chỉnh 7 |
| CustomField8 | string | | Trường tuỳ chỉnh 8 |
| CustomField9 | string | | Trường tuỳ chỉnh 9 |
| CustomField10 | string | | Trường tuỳ chỉnh 10 |
| Dữ liệu về điện/nước (sử dụng với hóa đơn điện nước) - Chỉ sử dụng với hóa đơn đặc thù | | | |
| PeriodName | string | | Kỳ thanh toán (sử dụng với hóa đơn điện/nước) |
| PeriodFromDate | DateTime | | Từ ngày |
| PeriodToDate | DateTime | | Đến ngày |
| NewIndex | decimal | | Chỉ số mới |
| OldIndex | decimal | | Chỉ số cũ |
| AmountOfConsumption | decimal | | Tổng điện tiêu thụ (sử dụng với hóa đơn điện) |
| WaterUsed | decimal | | Tổng số nước thiêu thụ (sử dụng với hóa đơn nước) |
| EnvironmmentFeeRate | decimal | | % Phí bảo vệ môi trường |
| EnvironmmentFeeAmount | decimal | | Tiền phí bảo vệ môi trường |
| ClockInfos | List | | Danh sách đồng hồ |
| Dữ liệu về khách sạn (sử dụng với hóa đơn khách sạn) - Chỉ sử dụng với hóa đơn đặc thù | | | |
| CheckIn | DateTime | | Ngày đến |
| CheckOut | DateTime | | Ngày đi |
| ExciseTaxRate | decimal | | thuế suất tiêu thụ đặc biệt |
| ServiceFeeRate | decimal | | Max của ServiceFeeRate ở Details |
| ServiceAmountOC | decimal | | Tổng tiền phí dịch vụ - nguyên tệ |
| ServiceAmount | decimal | | Tổng tiền phí dịch vụ - quy đổi |
| ExciseTaxRate | decimal | | Max của ExciseTaxRate ở Details |
| ExciseTaxAmountOC | decimal | | Tổng tiền thuế TTDB - nguyên tệ |
| ExciseTaxAmount | decimal | | Tổng tiền thuế TTDB - quy đổi |
| AccountObjectIdentificationNumber | string | | Căn cước công dân |
| Dữ liệu về hóa đơn Điều chỉnh/thay thế (chỉ bổ sung nếu phát hành hóa đơn thay thế/ điều chỉnh) | | | |
| ReferenceType | int | | Tính chất hóa đơn 1: thay thế 2: điều chỉnh |
| OrgInvoiceType | int | | Loại hóa đơn bị thay thế/điều chỉnh 1: Hóa đơn NĐ 123 3: Hóa đơn NĐ 51 |
| OrgInvTemplateNo | string | | Mẫu số hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvTemplateNo = 1 (ký hiệu đầu tiên) |
| OrgInvSeries | string | | Ký hiệu hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvSeries = C24MAA (bỏ ký hiệu đầu tiên) |
| OrgInvNo | string | | Số hóa đơn bị thay thế/điều chỉnh |
| OrgInvDate | string | | Ngày hóa đơn bị thay thế/điều chỉnh |
| InvoiceNote | string | | Lý do thay thế/điều chỉnh |
| Dữ liệu về Phiếu xuất kho (chỉ bổ sung thêm khi phát hành PXK) - Chỉ sử dụng với hóa đơn là PXK | | | |
| StockOutLegalName | string | | Tên (Tên người xuất hàng) |
| StockOutTaxCode | string | | Mã số thuế (MST người xuất hàng) |
| InternalCommand | string | | Lệnh điều động nội bộ |
| StockOutAddress | string | | Địa chỉ (Địa chỉ kho xuất hàng) |
| TransporterName | string | | Tên người vận chuyển |
| Transport | string | | Phương tiện vận chuyển |
| StockOutFullName | string | | Họ và tên người xuất hàng |
| TransportContractCode | string | | Hợp đồng số (Hợp đồng vận chuyển) |
| StockInLegalName | string | | Tên (Tên người nhận hàng) |
| StockInTaxCode | string | | Mã số thuế (Mã số thuế người nhận hàng) |
| StockInFullName | string | | Họ và tên người nhận hàng |
| StockInAddress | string | | Địa chỉ (Địa chỉ kho nhận hàng) |
| ContractCode | string | | Mã số thuế (MST người xuất hàng) |
| ContractDate | DateTime | | Hợp đồng kinh tế ngày |
| InternalCommandNo | string | | Lệnh điều động số |
| InternalCommandOwner | string | | Lệnh điều động của |
| InternalCommandDate | DateTime | | Lệnh điều động ngày |
| JournalMemo | string | | Về việc |
| StockTotalAmountOC | decimal | | Tổng tiền xuất kho nguyên tệ |
| StockTotalAmount | decimal | | Tổng tiền xuất kho quy đổi |
| Dữ liệu về đối tượng liên quan | | | |
| OriginalInvoiceDetail | List | x | Danh sách hàng hóa (được mô tả theo danh sách bên dưới) |
| TaxRateInfo | List | x (bắt buộc với hóa đơn GTGT) | Danh sách tổng hợp thuế suất (được mô tả theo danh sách bên dưới) |
| OptionUserDefined | OptionUserDefined | x (nếu không truyền sẽ lấy mặc định = 0) | Thông tin thiết lập số thập phân (được mô tả theo danh sách bên dưới) |
| OtherInfo | List | Chỉ sử dụng với hóa đơn đặc thù | Danh sách thông tin khác (được mô tả theo danh sách bên dưới) |
| FeeInfo | List | Chỉ sử dụng với hóa đơn đặc thù | Danh sách phí khác (được mô tả theo danh sách bên dưới) |
OriginalInvoiceDetail (dữ liệu dòng hàng hóa, dịch vụ)
| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| Dữ liệu chung về hàng hóa | | | |
| ItemType | integer | x | Loại hàng hóa 1: Hàng hóa thường 2: Khuyến mại 3: Dòng hàng Chiết khấu thương mại 4: Ghi chú/diễn giải 5: Hàng hóa đặc thù vận tải |
| SortOrder | integer | x | STT của dòng hàng (null với ItemType = 3 hoặc ItemType = 4) (bắt đầu từ 1) |
| LineNumber | integer | x | Vị trí của dòng hàng (bắt đầu từ 1) |
| ItemCode | string | | Mã hàng hóa |
| ItemName | string | x | Tên hàng hóa |
| UnitName | string | | Đơn vị tính |
| ExpiryDate | DateTime | | Hạn sử dụng Định dạng: yyyy-MM-dd |
| ChassisNumber | string | | Số khung |
| EngineNumber | string | | Số máy |
| LotNo | string | | Số lô |
| Dữ liệu về tiền hàng | | | |
| Quantity | decimal | x | Số lượng |
| UnitPrice | decimal | x | Đơn giá trước thuế, trước chiết khấu |
| AmountOC | decimal | x | Thành tiền trước thuế, trước chiết khấu - nguyên tệ (Quantity*UnitPrice) |
| Amount | decimal | x | Thành tiền trước thuế, trước chiết khấu - quy đổi Amount = AmountOC * ExchangeRate |
| DiscountRate | decimal | x | Tỷ lệ chiết khấu |
| DiscountAmountOC | decimal | x | Tiền chiết khấu - nguyên tệ (AmountOC*DiscountRate/100) |
| DiscountAmount | decimal | x | Tiền chiết khấu - quy đổi DiscountAmount = DiscountAmountOC * ExchangeRate |
| AmountWithoutVATOC | decimal | x | Thành tiền sau chiết khấu - nguyên tệ (AmountOC - DiscountAmountOC) |
| AmountWithoutVAT | decimal | x | Thành tiền sau chiết khấu - quy đổi AmountWithoutVAT = AmountWithoutVATOC * ExchangeRate |
| VATRateName | string | x | Loại thuế suất: KCT: không chịu thuế KKKNT: kê khai nộp thuế 0%: thuế suất 0% 5%: thuế suất 5% 8%: thuế suất 8% 10%: thuế suất 10% KHAC:x%: loại thuế suất khác (Ví dụ: KHAC:3.5%) Lưu ý: nếu là dòng ghi chú, diễn giải “ItemType”: 4 thì “VATRateName”: null |
| VATAmountOC | decimal | x | Tiền thuế - nguyên tệ (AmountWithoutVATOC*VATRate/100) |
| VATAmount | decimal | x | Tiền thuế - quy đổi VATAmount = VATAmountOC * ExchangeRate |
| WageAmount | decimal | | Tiền công - quy đổi WageAmount = WageAmountOC * ExchangeRate |
| WageAmountOC | decimal | | Tiền công - nguyên tệ |
| WagePriceAmount | decimal | | Đơn giá công |
| WagePriceDiscountAmount | decimal | | Chiết khấu đơn giá công |
| WageDiscountAmountOC | decimal | | Chiết khấu tiền công - nguyên tệ |
| InWards | decimal | | Thực nhập (dùng với PXK) |
| Dữ liệu về thuế TTDB - Chỉ sử dụng với hóa đơn đặc thù | | | |
| ExciseTaxAmountOC | decimal | | Tiền phí tiêu thụ đặc biệt - nguyên tệ ((AmountOC - DiscountAmountOC + ServiceAmountOC) * ExciseTaxRate)/100 |
| ExciseTaxAmount | decimal | | Tiền phí tiêu thụ đặc biệt - quy đổi ExciseTaxAmount = ExciseTaxAmountOC * ExchangeRate |
| ExciseTaxRate | decimal | | % phí tiêu thụ đặc biệt |
| UnitPriceAfterExciseVAT | decimal | | Đơn giá sau thuế tiêu thụ đặc biệt |
| AmountAfterExciseTaxOC | decimal | | Thành tiền sau thuế tiêu thụ đặc biệt - nguyên tệ |
| AmountAfterExciseTax | decimal | | Thành tiền sau thuế tiêu thụ đặc biệt - quy đổi AmountAfterExciseTax = AmountAfterExciseTaxOC * ExchangeRate |
| Dữ liệu về Phí dịch vụ - Chỉ sử dụng với hóa đơn đặc thù khách sạn | | | |
| ServiceAmountOC | decimal | | Tiền phí phục vụ - nguyên tệ ((AmountOC - DiscountAmountOC) * ServiceFeeRate)/100 |
| ServiceAmount | decimal | | Tiền phí phục vụ - quy đổi ServiceAmount = ServiceAmountOC * ExchangeRate |
| ServiceFeeRate | decimal | | % phí phục vụ |
| Dữ liệu về vận tải/kinh doanh vận tải - Chỉ sử dụng với hóa đơn đặc thù vận tải (ItemType =5) | | | |
| LicensePlate | string | | Biển số xe/ biển kiểm soát |
| ChassisNumber | string | | Số khung |
| EngineNumber | string | | Số máy |
TaxRateInfo (tổng hợp thuế suất)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| VATRateName | string | Loại thuế suất: KCT: không chịu thuế KKKNT: không kê khai nộp thuế 0%: thuế suất 0% 5%: thuế suất 5% 8%: thuế suất 8% 10%: thuế suất 10% KHAC:x%: loại thuế suất khác (Ví dụ: KHAC:3.5%) |
| AmountWithoutVATOC | decimal | Tổng tiền trước thuế của dòng hàng =(Sum(AmountWithoutVATOC, itemtype =1) - Sum(AmountWithoutVATOC, itemtype =3)) |
| VATAmountOC | decimal | Tổng tiền thuế của dòng hàng (Sum(VATAmountOC, itemType = 1) - Sum(VATAmountOC, itemType =3)) |
OtherInfo (thông tin khác)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| FieldName | string | Tên loại thông tin khác |
| DataType | string | Kiểu dữ liệu |
| FieldValue | string | Dữ liệu |
FeeInfo (phí khác)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| FeeName | string | Tên loại phí |
| FeeAmountOC | decimal | Tiền phí |
ClockInfo (thông tin về đồng hồ nước)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| ClockOrder | int | STT dòng mặt hàng (bắt đầu từ 1) |
| ClockCode | string | Mã đồng hồ |
| ClockSeri | string | Seri đồng hồ |
| LastIndex | decimal | Chỉ số mới |
| FirstIndex | decimal | Chỉ số cũ |
| Coefficient | decimal | Hệ số của đồng hồ |
| RefuelerNo | string | Xe tra nạp |
| LotNo | string | Số lô với hóa đơn thuốc |
| StartMeter | decimal | Số công tơ đầu |
| EndMeter | decimal | Số công tơ cuối |
| Temperature | decimal | Nhiệt độ |
| Density | decimal | Tỉ trọng |
| Gallon | decimal | Gallon |
| Liters | decimal | Số lít |
| ClockStatus | int | Trạng thái của đồng hồ (1 là thay mới đồng hồ => truyền thêm thông tin đồng hồ cũ vào các trường có Old) |
| ClockCodeOld | string | Mã đồng hồ cũ |
| ClockSeriOld | string | Seri đồng hồ cũ |
| LastIndexOld | decimal | Chỉ số mới của đồng hồ cũ |
| FirstIndexOld | decimal | Chỉ số cũ của đồng hồ cũ |
| CoefficientOld | decimal | Hệ số của đồng hồ cũ |
OptionUserDefined (thiết lập người dùng - hiển thị thập phân của tiền)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| MainCurrency | string | Mặc định luôn là VND |
| QuantityDecimalDigits | string | Số chữ số thập phân của số lượng |
| UnitPriceOCDecimalDigits | string | Số chữ số thập phân của đơn giá - nguyên tệ |
| UnitPriceDecimalDigits | string | Số chữ số thập phân của đơn giá - quy đổi |
| AmountOCDecimalDigits | string | Số chữ số thập phân của các loại dữ liệu tiền - nguyên tệ |
| AmountDecimalDigits | string | Số chữ số thập phân của các loại tiền sau tính toán - quy đổi |
| CoefficientDecimalDigits | string | Số chữ số thập phân của loại phần trăm |
| ExchangRateDecimalDigits | string | Số chữ số thập phân của tỷ giá |
PublishInvoiceData (Dữ liệu phát hành)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| RefID | string | Mã tham chiếu (truyền đúng RefID của hóa đơn ở bước khởi tạo XML) |
| TransactionID | string | Mã tra cứu (lấy ở bước tạo XML) |
| InvSeries | string | Ký hiệu hóa đơn (lấy ở bước tạo XML) |
| InvoiceData | string | Dữ liệu hóa đơn (dưới dạng XML đã ký ở bước ký) |
| IsInvoiceCalculatingMachine | boolean | Key đánh dấu hóa đơn có phát hành qua máy tính tiền không True: có |
| IsSendEmail | boolean | Có gửi hóa đơn khi phát hành thành công không |
| ReceiverName | string | Tên người nhận email |
| ReceiverEmail | string | Địa chỉ người nhận email, phân tách bằng ký tự ';' (dấu chấm phảy) |
InvoiceStatus (trạng thái hóa đơn)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| RefID | string | Mã tham chiếu hóa đơn |
| InvSeries | string | Ký hiệu hóa đơn |
| InvTempl | string | Mẫu số hóa đơn |
| BuyerName | string | Tên đơn vị người mua |
| BuyerTaxCode | string | Mã số thuế người mua |
| BuyerCode | string | Mã người mua |
| BuyerFullName | string | Họ tên người mua |
| TransactionID | string | Mã tra cứu hóa đơn |
| PublishStatus | int | Trạng thái phát hành hóa đơn 1: Đã phát hành |
| EInvoiceStatus | int | Trạng thái hóa đơn: 1: hóa đơn gốc 2: hóa đơn bị hủy 3: hóa đơn thay thế 5: hóa đơn điều chỉnh |
| RefInvoiceStatus | int | Trạng thái hóa đơn liên quan: 3: hóa đơn thay thế 5: hóa đơn điều chỉnh - Nếu RefInvoiceStatus <> 0, thì kiểm tra thêm EInvoiceStatus = 1 để xác định hóa đơn đó là: Bị thay thế hoặc Bị điều chỉnh Ví dụ: - nếu RefInvoiceStatus: 3 và EInvoiceStatus: 1 => Hóa đơn bị thay thế - nếu RefInvoiceStatus: 5 và EInvoiceStatus: 1 => Hóa đơn bị điều chỉnh |
| ReferenceType | int | Tính chất hóa đơn 0: Gốc 1: Thay thế 2: Điều chỉnh 5: Chiết khấu thương mại |
| InvoiceCode | string | Mã của CQT |
| SourceType | string | Nguồn dữ liệu hệ thống phát hành |
| SendTaxStatus | int | Trạng thái gửi CQT: 0: Chưa gửi CQT 1: Đã gửi CQT 2: HĐ hợp lệ (Thuế chấp nhận) 3: HĐ không hợp lệ (thuế từ chối) 4: TĐ không hợp lệ |
| PublishedTime | DateTime | Thời gian phát hành |
| InvNo | string | Số hóa đơn |
| ReceiverStatus | int | Trạng thái nhận hóa đơn của người mua 0: chưa nhận 1: đã nhận |
| IsSendMail | bool | Có gửi email cho người mua không |
Chứng thư số
| Tên trường | Kiểu dữ liệu | Diễn giải |
| TaxCode | string | Mã số thuế của Chứng thư số |
| CertificateSN | string | Mã chứng thư số (sử dụng ở bước phát hành) |
| UserName | string | Tài khoản Chứng thư số |
| AuthOrganizeName | string | Tên đơn vị chủ thể của Chứng thư số |
| EffectiveTime | DateTime | Thời gian bắt đầu có hiệu lực |
| ExpirationTime | DateTime | Thời gian hết hiệu lưc |

**Đối tượng CreateInvoiceResult**

| Tên trường | Kiểu dữ liệu | Mô tả |
| RefID | string | ID của hóa đơn gốc |
| TransactionID | string | Mã tra cứu hóa đơn |
| InvNo | string | Số hóa đơn |
| InvCode | string | Mã hóa đơn |
| InvTemplateNo | string | Mẫu số hóa đơn |
| InvSeries | string | Ký hiệu hóa đơn |
| InvDate | DateTime | Ngày hóa đơn |
| InvoiceData | string | Thông tin hóa đơn dạng XML |
| ErrorCode | string | Mã lỗi; để trống nếu tạo thành công |

**Body ví dụ**
```json
{"SignType":1,"InvoiceData":[{"RefID":"ORDER-001","InvSeries":"1C26TYY","InvTemplateNo":"1","InvDate":"2026-06-11","CurrencyCode":"VND","IsInvoiceSummary":false,"PaymentMethodName":"TM/CK","BuyerLegalName":"Công ty TNHH ABC","BuyerTaxCode":"0101234567","BuyerAddress":"123 Nguyễn Huệ, Q1, TP.HCM","BuyerFullName":"Nguyễn Văn A","BuyerEmail":"abc@example.com","TotalSaleAmountOC":10000000,"TotalAmountWithoutVATOC":10000000,"TotalVATAmountOC":1000000,"TotalAmountOC":11000000,"TotalAmountInWords":"Mười một triệu đồng","OriginalInvoiceDetail":[{"ItemType":1,"SortOrder":1,"LineNumber":1,"ItemName":"Sản phẩm A","ItemCode":"SP001","UnitName":"Cái","Quantity":10,"UnitPrice":1000000,"AmountOC":10000000,"DiscountRate":0,"DiscountAmountOC":0,"AmountWithoutVATOC":10000000,"VATRateName":"10%","VATAmountOC":1000000}],"TaxRateInfo":[{"VATRateName":"10%","AmountWithoutVATOC":10000000,"VATAmountOC":1000000}]}]}
```

### Phát hành hóa đơn ký bằng USB Token/File — Ký số dữ liệu XML

`POST {computerName}:12019/api/SignXML`  (item=post12019apisignxml)

Lưu ý: Đầu này sẽ KHÔNG dùng {BaseUrl} ở đầu link ký, sẽ chỉ gọi {computerName}:12019/api/SignXML
| -URL: http://{0}:{1}/api/SignXML Trong đó - {0} là tên máy chủ . - {1} là port ký của máy chủ. Misa đang để port mặc định ký nằm trong giải port(12019;12020;12021;12022;12023) VD : http://server01:12019/api/SignXML |
Link tải tool ký số: https://product.misa.vn/misasoftware/eInvoice/SignedService/R24/MISA_SignedService_Setup_Lastest.exe
Đối tác/KH cài tool ký số, thiết lập tool với CKS USB được cắm
Lưu ý: ở bước này XML mới được ký, chưa được phát hành, chưa có giá trị pháp lý, chưa lên hệ thống của MISA


**Query**

- `PinCode` (string) **bắt buộc** — "xxxxxxx", //mật khẩu của cks _vd: "xxxxxxx", //mật khẩu của cks_
- `XmlContent` (string) **bắt buộc** — {Đối tượng XML được tạo ở API Signtype:1 } _vd:  {Đối tượng XML được tạo ở API Signtype:1 }_

**Response**

- `Status` (int)  — trạng thái API _vd: 200_
- `PayLoad` (string)  — Chuỗi XML đã được ký số _vd: <xml...>_
- `Message` (string)  — thông báo lỗi nếu cố

**Header**

- `Content-Type` (string)  — application/json _vd: application/json_

**Body ví dụ**
```json
{
"PinCode":"12345678",
"XmlContent":"<?xml version=\"1.0\" encoding=\"utf-8\"?><HDon><DLHDon Id=\"3VFLI65368B5\"><TTChung><PBan>2.1.0</PBan><THDon>Hóa đơn giá trị gia tăng</THDon><KHMSHDon>1</KHMSHDon><KHHDon>C26TYY</KHHDon><SHDon>00000001</SHDon><NLap>2026-08-02</NLap><DVTTe>VND</DVTTe><TGia>1.00</TGia><HTTToan>TM/CK</HTTToan><MSTTCGP>0101243150</MSTTCGP><TTKhac><TTin><TTruong>IsTicket</TTruong><KDLieu>string</KDLieu><DLieu>False</DLieu></TTin></TTKhac></TTChung><NDHDon><NBan><Ten>CÔNG TY CỔ PHẦN MISA(SANDBOX)-MEINVOICE 03</Ten><MST>0101243150-733</MST><DChi>Duy Tân</DChi><TTKhac><TTin><TTruong>SellerAddress</TTruong><KDLieu>string</KDLieu><DLieu>Duy Tân</DLieu></TTin></TTKhac></NBan><NMua><Ten>Công ty cổ phần MISA</Ten><MST>0101243150</MST><DChi>Tầng 9 tòa nhà Technosoft, Duy Tân, Dịch Vọng Hậu, Cầu Giấy, Hà Nội</DChi><MKHang>MS001</MKHang><SDThoai>0241 522 526</SDThoai><DCTDTu>contact@misa.com.vn</DCTDTu><HVTNMHang>Nguyễn Xuân Hoàng</HVTNMHang><STKNHang>010124315087210</STKNHang><TNHang>Ngân hàng Việt Nam Thịnh Vượng</TNHang></NMua><DSHHDVu><HHDVu><TChat>1</TChat><STT>1</STT><MHHDVu>AOSM01</MHHDVu><THHDVu>Áo sơ mi Nam 40</THHDVu><DVTinh>Chiếc</DVTinh><SLuong>10.000000</SLuong><DGia>500000.000000</DGia><TLCKhau>0.0000</TLCKhau><STCKhau>0.000000</STCKhau><ThTien>5000000.000000</ThTien><TSuat>10%</TSuat><TTKhac><TTin><TTruong>Amount</TTruong><KDLieu>numeric</KDLieu><DLieu>5000000.0</DLieu></TTin><TTin><TTruong>AmountOC</TTruong><KDLieu>numeric</KDLieu><DLieu>5000000.0</DLieu></TTin><TTin><TTruong>AmountWithoutVATOC</TTruong><KDLieu>numeric</KDLieu><DLieu>5000000.0</DLieu></TTin><TTin><TTruong>SortOrder</TTruong><KDLieu>numeric</KDLieu><DLieu>1</DLieu></TTin><TTin><TTruong>UnitPrice</TTruong><KDLieu>numeric</KDLieu><DLieu>500000.0</DLieu></TTin><TTin><TTruong>VATAmount</TTruong><KDLieu>numeric</KDLieu><DLieu>500000.0</DLieu></TTin><TTin><TTruong>VATAmountOC</TTruong><KDLieu>numeric</KDLieu><DLieu>500000.0</DLieu></TTin></TTKhac></HHDVu></DSHHDVu><TToan><THTTLTSuat><LTSuat><TSuat>10%</TSuat><ThTien>5000000.000000</ThTien><TThue>500000.000000</TThue></LTSuat></THTTLTSuat><TgTCThue>5000000.000000</TgTCThue><TgTThue>500000.000000</TgTThue><TTCKTMai>0.000000</TTCKTMai><TgTTTBSo>5500000.000000</TgTTTBSo><TgTTTBChu>Năm triệu năm trăm nghìn đồng.</TgTTTBChu><TTKhac><TTin><TTruong>TotalAmount</TTruong><KDLieu>numeric</KDLieu><DLieu>5500000.0</DLieu></TTin><TTin><TTruong>TotalAmountWithoutVAT</TTruong><KDLieu>numeric</KDLieu><DLieu>5000000.0</DLieu></TTin><TTin><TTruong>TotalAmountWithoutVATOC</TTruong><KDLieu>numeric</KDLieu><DLieu>5000000.0</DLieu></TTin><TTin><TTruong>TotalSaleAmount</TTruong><KDLieu>numeric</KDLieu><DLieu>5000000.0</DLieu></TTin><TTin><TTruong>TotalSaleAmountOC</TTruong><KDLieu>numeric</KDLieu><DLieu>5000000.0</DLieu></TTin><TTin><TTruong>TotalVATAmount</TTruong><KDLieu>numeric</KDLieu><DLieu>500000.0</DLieu></TTin><TTin><TTruong>TotalAmountOC</TTruong><KDLieu>numeric</KDLieu><DLieu>5500000.0</DLieu></TTin><TTin><TTruong>TotalVATAmountOC</TTruong><KDLieu>numeric</KDLieu><DLieu>500000.0</DLieu></TTin></TTKhac></TToan></NDHDon><TTKhac><TTin><TTruong>InvoiceTemplateID</TTruong><KDLieu>string</KDLieu><DLieu>0dac7bf5-1c11-447b-b389-cbe1ef989ebe</DLieu></TTin><TTin><TTruong>IsTaxReduction43</TTruong><KDLieu>numeric</KDLieu><DLieu>False</DLieu></TTin><TTin><TTruong>RefID</TTruong><KDLieu>string</KDLieu><DLieu>d66778f9-94ac-4e3f-8517-bc0c7d715b63</DLieu></TTin><TTin><TTruong>AmountDecimalDigits</TTruong><KDLieu>string</KDLieu><DLieu>0</DLieu></TTin><TTin><TTruong>AmountOCDecimalDigits</TTruong><KDLieu>string</KDLieu><DLieu>0</DLieu></TTin><TTin><TTruong>CoefficientDecimalDigits</TTruong><KDLieu>string</KDLieu><DLieu>0</DLieu></TTin><TTin><TTruong>ExchangRateDecimalDigits</TTruong><KDLieu>string</KDLieu><DLieu>0</DLieu></TTin><TTin><TTruong>MainCurrency</TTruong><KDLieu>string</KDLieu><DLieu>VND</DLieu></TTin><TTin><TTruong>QuantityDecimalDigits</TTruong><KDLieu>string</KDLieu><DLieu>0</DLieu></TTin><TTin><TTruong>UnitPriceDecimalDigits</TTruong><KDLieu>string</KDLieu><DLieu>0</DLieu></TTin><TTin><TTruong>UnitPriceOCDecimalDigits</TTruong><KDLieu>string</KDLieu><DLieu>0</DLieu></TTin><TTin><TTruong>AppID</TTruong><KDLieu>string</KDLieu><DLieu>0B14F571F2404C59A3B9D4276EFC02C9</DLieu></TTin><TTin><TTruong>TransactionID</TTruong><KDLieu>string</KDLieu><DLieu>3VFLI65368B5</DLieu></TTin></TTKhac></DLHDon><DLQRCode>0002019999003534N3P0W4ZKNTCCJCLJX6MQ13VFLI65368B501130101243150733020110306C26TYY04011050820260802060755000006304FC32</DLQRCode><DSCKS><NBan></NBan></DSCKS></HDon>"
}
```

### Phát hành hóa đơn ký bằng USB Token/File — Phát hành XML đã ký số

`POST /invoice/publishing/token`  (item=postinvoicepublishingtoken2)

- Sau khi tạo XML thô, Ký số thì thực hiện gọi API này để đẩy hóa đơn lên Cloud
- Xem hóa đơn tại: https://app3.meinvoice.vn/v3/bao-cao/bang-ke-hd
Lưu ý: đây là bước cuối cùng thực hiện phát hành XML đã ký, thực hiện xong bước này, hóa đơn có hiệu lực, lên Báo cáo/Bảng kê hóa đơn đã sử dụng của MISA


**Query**

- `SignType` (int) **bắt buộc** — Loại ký số _vd: 2_
- `InvoiceData` (object)  — NULL
- `PublishInvoiceData` (object) **bắt buộc** — Danh sách PublishInvoiceData _vd: [{PublishInvoiceData}]_

**Response**

- `success` (bool)  — Trạng thái của request
- `errorCode` (string)  — mã lỗi nếu có
- `descriptionErrorCode` (string)  — mô tả mã lỗi
- `createInvoiceResult` (string)  — NULL
- `publishInvoiceResult` (string)  — [danh sách thông tin hóa đơn sau phát hành]

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string) **bắt buộc** — ClientID cấp khi đăng ký subscription MeInvoice trên Developer Portal. _vd: ClientID cấp khi đăng ký subscription MeInvoice trên Developer Portal._

**Mô tả đối tượng PublishInvoiceData**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| RefID | string | Mã tham chiếu (truyền đúng RefID của hóa đơn ở bước khởi tạo XML) |
| TransactionID | string | Mã tra cứu (lấy ở bước tạo XML) |
| InvSeries | string | Ký hiệu hóa đơn (lấy ở bước tạo XML) |
| InvoiceData | string | Dữ liệu hóa đơn (dưới dạng XML đã ký ở bước ký) |
| IsInvoiceCalculatingMachine | boolean | Key đánh dấu hóa đơn có phát hành qua máy tính tiền không True: có |
| IsSendEmail | boolean | Có gửi hóa đơn khi phát hành thành công không |
| ReceiverName | string | Tên người nhận email |
| ReceiverEmail | string | Địa chỉ người nhận email, phân tách bằng ký tự ';' (dấu chấm phảy) |

**Đối tượng PublishInvoiceResult**

| Tên trường | Kiểu dữ liệu | Mô tả |
| RefID | string | ID của hóa đơn gốc |
| TransactionID | string | TransactionID |
| InvTemplateNo | string | Mẫu số hóa đơn |
| InvSeries | string | Ký hiệu hóa đơn |
| InvNo | string | Số hóa đơn |
| InvCode | string | Mã CQT cấp đối với hóa đơn máy tính tiền |
| InvDate | DateTime | Ngày hóa đơn |
| ErrorCode | string | Mã lỗi |
| CustomData | Dictionary | Dữ liệu bổ sung |

**Body ví dụ**
```json
{
	"SignType": 1,
	"InvoiceData": null,
	"PublishInvoiceData": [
		{
			"RefID": "f1474256-34c6-4eba-a102-8630b28bc0f3",
			"TransactionID": "8BFKI3D_G4V_",
            "InvSeries":"1C26TYY",
			"InvoiceData":"<?xml version=\"1.0\" encoding=\"utf-8\"?><HDon><DLHDon Id=\"NPU2F22VVX\"><TTChung><PBan>2.0.0</PBan><THDon>Hóa đơn giá trị gia tăng</THDon><KHMSHDon>1</KHMSHDon><KHHDon>K21TND</KHHDon><SHDon>00000004</SHDon><NLap>2021-12-14</NLap><DVTTe>VND</DVTTe><TGia>1.00</TGia><HTTToan>TM/CK</HTTToan><MSTTCGP>0101243150</MSTTCGP><TTKhac><TTin><TTruong>EnvironmmentFeeRate</TTruong><KDLieu>numeric</KDLieu><DLieu>0</DLieu></TTin></TTKhac></TTChung><NDHDon><NBan><Ten>NMD</Ten><MST>2222222222-433</MST><DChi>HN</DChi><SDThoai>0971500731</SDThoai><DCTDTu>testmisa@yahoo.com</DCTDTu></NBan><NMua><Ten>Công ty cổ phần MISA</Ten><MST>0101243150</MST><DChi>Tầng 9 tòa nhà Technosoft, Duy Tân, Dịch Vọng Hậu, Cầu Giấy, Hà Nội</DChi><MKHang>MS001</MKHang><SDThoai>0241 522 526</SDThoai><DCTDTu>contact@misa.com.vn</DCTDTu><HVTNMHang>Nguyễn Xuân Hoàng</HVTNMHang><STKNHang>010124315087210</STKNHang><TNHang>Ngân hàng Việt Nam Thịnh Vượng</TNHang></NMua><DSHHDVu><HHDVu><TChat>1</TChat><STT>1</STT><MHHDVu>AOSM01</MHHDVu><THHDVu>Áo sơ mi Nam 40</THHDVu><DVTinh>Chiếc</DVTinh><SLuong>10.000000</SLuong><DGia>500000.000000</DGia><TLCKhau>5.0000</TLCKhau><STCKhau>250000.000000</STCKhau><ThTien>4750000.000000</ThTien><TSuat>5%</TSuat><TTKhac><TTin><TTruong>AmountOC</TTruong><KDLieu>numeric</KDLieu><DLieu>5000000.0</DLieu></TTin></TTKhac></HHDVu><HHDVu><TChat>1</TChat><STT>2</STT><MHHDVu>AOSM02</MHHDVu><THHDVu>Áo sơ nữ</THHDVu><DVTinh>Chiếc</DVTinh><SLuong>5.000000</SLuong><DGia>400000.000000</DGia><TLCKhau>10.0000</TLCKhau><STCKhau>200000.000000</STCKhau><ThTien>4750000.000000</ThTien><TSuat>5%</TSuat><TTKhac><TTin><TTruong>AmountOC</TTruong><KDLieu>numeric</KDLieu><DLieu>2000000.0</DLieu></TTin></TTKhac></HHDVu><HHDVu><TChat>1</TChat><STT>3</STT><MHHDVu>AOSM03</MHHDVu><THHDVu>Áo sơ mi trẻ em</THHDVu><DVTinh>Chiếc</DVTinh><SLuong>10.000000</SLuong><DGia>100000.000000</DGia><TLCKhau>1.0000</TLCKhau><STCKhau>10000.000000</STCKhau><ThTien>4750000.000000</ThTien><TSuat>KHAC:5.50%</TSuat><TTKhac><TTin><TTruong>AmountOC</TTruong><KDLieu>numeric</KDLieu><DLieu>1000000.0</DLieu></TTin></TTKhac></HHDVu></DSHHDVu><TToan><THTTLTSuat><LTSuat><TSuat>5%</TSuat><ThTien>950000.000000</ThTien><TThue>47500.000000</TThue></LTSuat><LTSuat><TSuat>KHAC:5.50%</TSuat><ThTien>990000.000000</ThTien><TThue>54450.000000</TThue></LTSuat></THTTLTSuat><TgTCThue>7540000.000000</TgTCThue><TgTThue>381950.000000</TgTThue><TTCKTMai>460000.000000</TTCKTMai><TgTTTBSo>7921950.000000</TgTTTBSo><TgTTTBChu>Bảy triệu chín trăm hai mươi mốt nghìn chín trăm năm mươi đồng.</TgTTTBChu></TToan></NDHDon><TTKhac><TTin><TTruong>InvoiceTemplateID</TTruong><KDLieu>string</KDLieu><DLieu>99bb4a6a-1393-47ad-b4fb-229ea363e014</DLieu></TTin><TTin><TTruong>RefID</TTruong><KDLieu>string</KDLieu><DLieu>d0746fa0-8279-4f90-9281-6debd4123f0d</DLieu></TTin><TTin><TTruong>AppID</TTruong><KDLieu>string</KDLieu><DLieu>0B14F571F2404C59A3B9D4276EFC02C9</DLieu></TTin><TTin><TTruong>TransactionID</TTruong><KDLieu>string</KDLieu><DLieu>NPU2F22VVX</DLieu></TTin></TTKhac></DLHDon><DLQRCode>000201999600320A7A522BDA474B7BBFC29E057DB6DFD001132222222222433020110306K21TND04014050820211214060779219506304346A</DLQRCode><DSCKS><NBan><Signature Id=\"seller\" xmlns=\"http://www.w3.org/2000/09/xmldsig#\"><SignedInfo><CanonicalizationMethod Algorithm=\"http://www.w3.org/TR/2001/REC-xml-c14n-20010315\" /><SignatureMethod Algorithm=\"http://www.w3.org/2000/09/xmldsig#rsa-sha1\" /><Reference URI=\"#NPU2F22VVX\"><Transforms><Transform Algorithm=\"http://www.w3.org/2000/09/xmldsig#enveloped-signature\" /></Transforms><DigestMethod Algorithm=\"http://www.w3.org/2000/09/xmldsig#sha1\" /><DigestValue>pR4KwUE9sr5FSjEuTgScagGRm/4=</DigestValue></Reference><Reference URI=\"#SigningTime\"><DigestMethod Algorithm=\"http://www.w3.org/2000/09/xmldsig#sha1\" /><DigestValue>OmjYoGUN2J4DRG7oH3v5liqB4+0=</DigestValue></Reference></SignedInfo><SignatureValue>WHs8KzMJRyDb+NPnbVbfpZyFLvZ28gfkCjWiX/jC40GMpO8k0ujzTRvDlPyOVAkOEuqSc03+dpj5oaTb39zcRaPeO+giHTnhBMgo0k6Vk7B6cOzF57OrKyc43+TjWAvUGybvVPelK8PaG4iax0vXALnUF6BCIMNe2wTvD9U0r8lhiAhjtWq+OaGVgM/IGv3Vxj4OQplI/Mf7q/LAhvVeRlud2lBBoSCS68pUfWYdmDIRQ8mr5K6+jRYQ4C5FlSuaJLzSLw1c3WH1aMOJTgJJ/QrycDFDILURTyc+LwAeLkH1byzcrozktf0lKm5gwlZZz59/17GrHaqyG+gUQfjkvw==</SignatureValue><KeyInfo><X509Data><X509SubjectName>Description=MST:2222222222-433, CN=2222222222-433, OU=2222222222-433, O=2222222222-433, L=hn, S=hn, C=vn</X509SubjectName><X509Certificate>MIIDmTCCAoGgAwIBAgIBATANBgkqhkiG9w0BAQUFADCBjzELMAkGA1UEBhMCdm4xCzAJBgNVBAgTAmhuMQswCQYDVQQHEwJobjEXMBUGA1UEChMOMjIyMjIyMjIyMi00MzMxFzAVBgNVBAsTDjIyMjIyMjIyMjItNDMzMRcwFQYDVQQDEw4yMjIyMjIyMjIyLTQzMzEbMBkGA1UEDRMSTVNUOjIyMjIyMjIyMjItNDMzMB4XDTIxMTEyOTAzMTYwMFoXDTIyMTEyOTAzMTYwMFowgY8xCzAJBgNVBAYTAnZuMQswCQYDVQQIEwJobjELMAkGA1UEBxMCaG4xFzAVBgNVBAoTDjIyMjIyMjIyMjItNDMzMRcwFQYDVQQLEw4yMjIyMjIyMjIyLTQzMzEXMBUGA1UEAxMOMjIyMjIyMjIyMi00MzMxGzAZBgNVBA0TEk1TVDoyMjIyMjIyMjIyLTQzMzCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAKc7M6VS0HA7LJz4+5WsxBrILu03dq6uYaymN8A06NjNl/FjDSaG9APfCj8ATPVl/kbkdjK2AgR3AtP7tHd+6xTBrPYDwSIALposDT69m4vnb6s+zQjmM+kqeTIlrSV/3l3GoAVbutsIu+LDR5g/zzIIPQh9uzSwWs7hyCXzOpVNJu24l4bOtTuDD8lADl1i1LNWXMS+WKrjn/OrsiR5c+Fb45P8/H3W0JTZuCKoXCz4iRj5SGJ2f3YT9d4Rm1/AJ1NyhE7RiQwIhAaiyWY4rjUOpTcmFV6lG1CQt9XAG0kzE5oYCZj0tPMz/XmV1OpRFv1EbFkTBa19pqNVgHTwe1sCAwEAATANBgkqhkiG9w0BAQUFAAOCAQEAGi9F9GTxMxr/zYcXiECK1TxdtIMFybNqXvGf3KLiLDXy97x0fpe7o30AKsvnxN64VPFBQiQwq4e42KWXj4YIugBBt5yo8MAay6WQ1QvrQVrHv0eyrR8cgOuO7FoVIxg/QNhJkfZ92xfPrx/XfbS7c3vm9yVvmcfiRbt8OlNvzVs9DCXvtz/7s6UTFgRfgf5G2fFoNZ3HtRFlARdje9FVASFdMM5nY6yeCkFKDmVJJAIRNfSETX5VF8KNMh+73sPY0l7Nz/Q26aL7kIF4mn3yL63RlZHrT1qkjIijSkla2z+/CvLcXZDB1w2iDoqdEke77n3DDb+gkU7SzuyaIUF+RA==</X509Certificate></X509Data></KeyInfo></Signature></NBan></DSCKS></HDon>" ,
			"IsSendEmail": false,
			"ReceiverName": "Nguyễn Văn A",
			"ReceiverEmail": "ngominhdai92@gmail.com"
		}
	]
}
```

## Tra cứu & tải hóa đơn

### Tra cứu & tải hóa đơn — Gửi email cho khách hàng

`POST /invoice/sendemail`  (item=postinvoicesendemail)

Dùng để gửi hóa đơn đã phát hành vào email người nhận.
Lưu ý: 
- API chỉ cho phép gửi những hóa đơn Hợp lệ, được cấp mã vào email người nhận


**Query**

- `SendEmailDatas` (List<SendEmailData>) **bắt buộc** — Danh sách gửi email của hóa đơn - Xem mô tả SendEmailData
- `IsInvoiceCode` (bool) **bắt buộc** — true: hóa đơn có mã cơ quan thuế, false: hóa đơn không mã _vd: false_
- `IsInvoiceCalculatingMachine` (bool) **bắt buộc** — true: hóa đơn loại máy tính tiền, false: hóa đơn không phải MTT _vd: false_

**Response**

- `Success` (bool)  — Trạng thái của request true/false
- `errorCode` (string)  — mã lỗi nếu có
- `descriptionErrorCode` (string)  — mô tả mã lỗi
- `errors` (List<string>)  — Danh sách chi tiết lỗi trả về
- `Data` (List<SendEmailResult>)  — Danh sách kết quả gửi email - Xem mô tả SendEmailResult
- `customData` (object)  — Thông tin khác(nếu có)

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_

**Mô tả đối tượng SendEmailData**

| Tên trường | Kiểu dữ liệu | Mô tả |
| TransactionID | string | Mã tra cứu hóa đơn |
| ReceiverName | string | Tên người nhận |
| ReceiverEmail | string | Email nhận hóa đơn |
| CCEmail | string | Email cc |
| ReplyEmail | string | Email reply phản hồi |

**Mô tả đối tượng SendEmailResult**

| Tên trường | Kiểu dữ liệu | Mô tả |
| TransactionID | string | Mã tra cứu hóa đơn |
| RefID | string | ID hóa đơn |
| RefDetailID | Guid | ID của dòng TBSS detail |
| SendEmailStatus | int | Trạng thái gửi: 0 là chưa gửi, 1 là đang gửi, 2 là gửi lỗi, 3 là đã gửi, 4 là yêu cầu gửi mail |
| ErrorCode | string | Mã lỗi |

**Body ví dụ**
```json
{
    "SendEmailDatas":
                [{
                    "TransactionID":"Mã tra cứu",
                    "ReceiverName":"Tên người nhận",
                    "ReceiverEmail":"Email nhận hóa đơn",
                    "CCEmail":"Email cc",
                    "ReplyEmail":"Email reply phản hồi"
                }],
    "IsInvoiceCode":false,
    "IsInvoiceCalculatingMachine":false
}

```

### Tra cứu & tải hóa đơn — Lấy trạng thái hóa đơn

`POST /invoice/status`  (item=postinvoicestatus)

API tra cứu trạng thái xử lý của một hoặc nhiều hóa đơn sau khi phát hành. Hỗ trợ tra cứu theo TransactionID (do MeInvoice trả về khi phát hành) hoặc theo mã tra cứu (số hóa đơn).
Lưu ý: Hóa đơn có thể ở trạng thái "đang xử lý" trong vài giây. Khuyến nghị poll status với interval 3-5 giây, tối đa 3 lần thử trước khi coi là lỗi.
Luồng nghiệp vụ: Token → Publishing → Status → PublishView / Download.


**Path**

- `inputType` (int)  — type input: 1=TransactionID - 2=RefID _vd: 1_
- `invoiceWithCode` (bool)  — true: hóa đơn có mã - false: hoa đơn không mã _vd: false_
- `invoiceCalcu` (bool)  — true: hóa đơn máy tính tiền _vd: false_

**Query**

- `List danh sách mã tra cứu hoặc refid` (string[]) **bắt buộc** — Danh sách mã cần tra cứu. inputType=1: danh sách TransactionID. inputType=2: danh sách mã tra cứu (số hóa đơn). _vd: ["TX123456","TX123457"]_

**Response**

- `Success` (bool)  — true = thành công. _vd: true_
- `Data` (List<InvoiceStatus>)  — Danh sách trạng thái hóa đơn - Xem mô tả InvoiceStatus
- `ErrorCode` (string)  — Mã lỗi.
- `DescriptionErrorCode` (string)  — Mô tả chi tiết mã lỗi
- `Errors` (string[])  — Danh sách lỗi chi tiết.
- `CustomData` (object)  — Thông tin khác(nếu có)

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_

**Mô tả đối tượng InvoiceStatus**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| RefID | string | Mã tham chiếu hóa đơn |
| InvSeries | string | Ký hiệu hóa đơn |
| InvTempl | string | Mẫu số hóa đơn |
| BuyerName | string | Tên đơn vị người mua |
| BuyerTaxCode | string | Mã số thuế người mua |
| BuyerCode | string | Mã người mua |
| BuyerFullName | string | Họ tên người mua |
| TransactionID | string | Mã tra cứu hóa đơn |
| PublishStatus | int | Trạng thái phát hành hóa đơn 1: Đã phát hành |
| EInvoiceStatus | int | Trạng thái hóa đơn: 1: hóa đơn gốc 2: hóa đơn bị hủy 3: hóa đơn thay thế 5: hóa đơn điều chỉnh |
| RefInvoiceStatus | int | Trạng thái hóa đơn liên quan: 3: hóa đơn thay thế 5: hóa đơn điều chỉnh - Nếu RefInvoiceStatus <> 0, thì kiểm tra thêm EInvoiceStatus = 1 để xác định hóa đơn đó là: Bị thay thế hoặc Bị điều chỉnh Ví dụ: - nếu RefInvoiceStatus: 3 và EInvoiceStatus: 1 => Hóa đơn bị thay thế - nếu RefInvoiceStatus: 5 và EInvoiceStatus: 1 => Hóa đơn bị điều chỉnh |
| ReferenceType | int | Tính chất hóa đơn 0: Gốc 1: Thay thế 2: Điều chỉnh 5: Chiết khấu thương mại |
| InvoiceCode | string | Mã của CQT |
| SourceType | string | Nguồn dữ liệu hệ thống phát hành |
| SendTaxStatus | int | Trạng thái gửi CQT: 0: Chưa gửi CQT 1: Đã gửi CQT 2: HĐ hợp lệ (Thuế chấp nhận) 3: HĐ không hợp lệ (thuế từ chối) 4: TĐ không hợp lệ |
| PublishedTime | DateTime | Thời gian phát hành |
| InvNo | string | Số hóa đơn |
| ReceiverStatus | int | Trạng thái nhận hóa đơn của người mua 0: chưa nhận 1: đã nhận |
| IsSendMail | bool | Có gửi email cho người mua không |

**Body ví dụ**
```json
["44C_T5_4MR9P"]
```

### Tra cứu & tải hóa đơn — Xem HĐ sau phát hành

`POST /invoice/publishview`  (item=postinvoicepublishview)

API lấy link xem hóa đơn chính thức sau khi đã phát hành thành công. Link trả về có thể mở trực tiếp trên trình duyệt hoặc gửi cho khách hàng để xem/xác nhận.
Lưu ý:
- Chỉ xem được hóa đơn đã phát hành thành công (status = 1). Hóa đơn đang xử lý sẽ trả về lỗi.
- Link xem có thời hạn, hết hạn cần gọi lại API.
- Không dùng link này để tải hóa đơn — dùng POST /invoice/Download để tải file PDF/XML.Luồng nghiệp vụ: Token → Publishing → Status → PublishView.


**Query**

- `List mã tra cứu` (string[]) **bắt buộc** — Danh sách TransactionID của các hóa đơn đã phát hành thành công cần xem. _vd: ["TX123456","TX123457"]_

**Response**

- `Success` (bool)  — true = thành công. _vd: true_
- `Data` (ViewLink[])  — Mảng URL xem hóa đơn: TransactionID, Link (URL HTML). _vd: [{"TransactionID":"...","Link":"https://..."}]_
- `ErrorCode` (string)  — Mã lỗi nếu có.
- `Errors` (string[])  — Chi tiết lỗi.

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_

**Body ví dụ**
```json
["44C_T5_4MR9P"]
```

### Tra cứu & tải hóa đơn — Tải dữ liệu hóa đơn

`POST /invoice/Download`  (item=postinvoicedownload)

API tải file hóa đơn (PDF hoặc XML) của các hóa đơn đã phát hành thành công. Hỗ trợ tải hàng loạt theo danh sách TransactionID.
Lưu ý:
- Chỉ tải được hóa đơn đã phát hành thành công.
- File PDF từ HSM đã bao gồm chữ ký số.
- Nếu cần file XML để tích hợp vào hệ thống kế toán, dùng downloadDataType="Xml".Luồng nghiệp vụ: Token → Publishing → Status → Download.
Giới hạn 60 lượt gọi request/60s


**Path**

- `downloadDataType` (string)  — Định dạng tải: "Pdf" (mặc định), "Xml". _vd: Pdf_
- `invoiceWithCode` (bool)  — true: hóa đơn có mã kèm QR code. _vd: false_
- `invoiceCalcu` (bool)  — true: hóa đơn máy tính tiền. _vd: false_

**Query**

- `Body request` (List<string>) **bắt buộc** — Danh sách TransactionID cần tải. _vd: ["TX123456"]_

**Response**

- `Success` (bool)  — true = thành công. _vd: true_
- `Data` (List<InvoiceDataPublished>)  — Danh sách hóa đơn đã phát hành - Xem mô tả InvoiceDataPublished
- `ErrorCode` (string)  — Mã lỗi.
- `DescriptionErrorCode` (string)  — Mô tả chi tiết mã lỗi
- `Errors` (List<string>)  — Danh sách chi tiết lỗi
- `CustomData` (object)  — Thông tin khác(nếu có)

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_

**Mô tả đối tượng InvoiceDataPublished**

| Tên trường | Kiểu dữ liệu | Mô tả |
| TransactionID | string | Mã tra cứu hóa đơn |
| data | string | Dữ liệu hóa đơn. Tùy định dạng tải: XML là nội dung XML; PDF là nội dung PDF được mã hóa Base64; All là tệp ZIP chứa XML và PDF được mã hóa Base64; HTML là nội dung HTML |
| ErrorCode | string | Mã lỗi |

**Body ví dụ**
```json
["44C_T5_4MR9P"]
```

### Tra cứu & tải hóa đơn — Chuyển đổi hóa đơn giấy

`POST /invoice/voucher-paper`  (item=postinvoicevoucherpaper)

API chuyển đổi hóa đơn điện tử đã phát hành sang hóa đơn giấy theo quy định tại Nghị định 123/2020/NĐ-CP. Trong một số trường hợp, khách hàng yêu cầu hóa đơn giấy (bản in có chữ ký sống và đóng dấu).
Lưu ý:
- Giới hạn tối đa 50 hóa đơn mỗi lần gọi. Vượt quá → lỗi HTTP 400.
- Chỉ chuyển đổi được hóa đơn đã phát hành thành công.Luồng nghiệp vụ: Token → Publishing → Status → VoucherPaper.
Giới hạn 60 lượt gọi request/60s


**Path**

- `converter` (string) **bắt buộc** — Họ tên người thực hiện chuyển đổi. _vd: Nguyễn Văn A_
- `convertDate` (string (yyyy-MM-dd)) **bắt buộc** — Ngày thực hiện chuyển đổi. _vd: 2026-06-16_
- `invoiceWithCode` (bool)  — true: hóa đơn có mã. _vd: false_
- `invoiceCalcu` (bool)  — true: hóa đơn bảng kê. _vd: false_

**Query**

- `Body request` (string[]) **bắt buộc** — Danh sách TransactionID cần chuyển đổi. Tối đa 50 hóa đơn/request. _vd: ["TX123456"]_

**Response**

- `Success` (bool)  — true = thành công. _vd: true_
- `Data` (ConvertResult[])  — Kết quả chuyển đổi: TransactionID, ErrorCode. _vd: [{"TransactionID":"...","ErrorCode":null}]_
- `ErrorCode` (string)  — Mã lỗi tổng.
- `Errors` (string[])  — Danh sách lỗi chi tiết.

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_

**Mô tả InvoiceDataPublished**

Mô tả InvoiceDataPublished
[
 {
 "TransactionID": “Mã tra cứu hóa đơn”,
 "Data": “Dữ liệu của hóa đơn”,
 }
]

**Body ví dụ**
```json
["TranID1", "TranID1"]
```

### Tra cứu & tải hóa đơn — Lấy hóa đơn theo ký hiệu

`POST /invoice/paging`  (item=postinvoicepaging)

API tra cứu danh sách hóa đơn đã phát hành theo ký hiệu mẫu, có phân trang và hỗ trợ nhiều bộ lọc (ngày, trạng thái, từ khóa). Hữu ích khi đối tác cần đồng bộ danh sách hóa đơn về hệ thống của mình.
Luồng nghiệp vụ: Token → Publishing → Status → Paging (tra cứu danh sách).
Giới hạn 60 lượt gọi request/60s


**Path**

- `invoiceWithCode` (bool)  — true: hóa đơn có mã. _vd: true_

**Query**

- `FromDate` (string (yyyy-MM-dd))  — Ngày bắt đầu lọc. _vd: 2026-01-01_
- `ToDate` (string (yyyy-MM-dd))  — Ngày kết thúc lọc. _vd: 2026-06-16_
- `Skip` (int) **bắt buộc** — số hóa đơn bỏ qua _vd: 0_
- `Take` (int) **bắt buộc** — Số hóa đơn lấy _vd: 50_
- `ListInvTemplate` (string[])  — Danh sách ký hiệu hóa đơn _vd: ["1C26TYY]_

**Response**

- `Success` (bool)  — true = thành công. _vd: true_
- `Data` (PagingResult)  — Kết quả phân trang: Total (tổng số bản ghi), Items[] (danh sách hóa đơn: TransactionID, InvNo, InvDate, BuyerName, BuyerTaxCode, TotalAmount, Status). _vd: {"Total":100,"Items":[{...}]}_
- `ErrorCode` (string)  — Mã lỗi.
- `Errors` (string[])  — Danh sách lỗi chi tiết.

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_

**Mô tả đối tượng InvoiceData**

- InvoiceData (Dữ liệu hóa đơn)
| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| Dữ liệu chung | | | |
| RefID | guid | x | Mã tham chiếu của hóa đơn (check trùng hóa đơn theo key này, lưu lại để xử lý nghiệp vụ về sau, MISA kiến nghị định danh mã này theo từng đơn hàng phát sinh) |
| InvSeries | string | x | Ký hiệu hóa đơn |
| InvDate | string | x | Ngày phát hành hóa đơn (định dạng yyyy-MM-dd) |
| CurrencyCode | string | | Mã tiền tệ (mặc định VND) |
| ExchangeRate | decimal | | Tỷ giá (mặc định 1) |
| PaymentMethodName | string | x | Hình thức thanh toán (mặc định TM/CK) |
| IsInvoiceSummary | boolean | x | True: nếu hóa đơn gửi theo bảng tổng hợp (đối với hóa đơn không mã, lấy từ api template) mặc định false |
| IsSendEmail | bool | | Có gửi email khi phát hành thành công không (Chỉ thực hiện gửi ở Product) |
| ReceiverName | string | | Tên người nhận email |
| ReceiverEmail | string | | Địa chỉ nhận email, phân tách bởi dấu ; (chấm phảy) - Tối đa 255 ký tự |
| SellerShopCode | string | | Mã cửa hàng |
| SellerShopName | string | | Tên cửa hàng |
| Dữ liệu về người mua | | | |
| BuyerCode | string | | Mã của người mua |
| BuyerLegalName | string | x (nếu có BuyerTaxCode) | Tên đơn vị |
| BuyerTaxCode | string | | Mã số thuế của người mua |
| BuyerAddress | string | x (nếu có BuyerTaxCode) | Địa chỉ của người mua |
| BuyerFullName | string | | Họ và tên của người mua |
| BuyerPhoneNumber | string | | Số điện thoại của người mua |
| BuyerEmail | string | | Email của người mua (chỉ được phép 1 email) |
| BuyerBankAccount | string | | Số tài khoản ngân hàng của người mua |
| BuyerBankName | string | | Tên ngân hàng của người mua |
| BuyerIDNumber | string | | Số định danh cá nhân Một chuỗi gồm 12 ký tự dạng số, không validate theo cấu trúc chi tiết , Không bắt buộc (Chỉ sử dụng ở ND70) |
| BuyerPassport | string | | Số hộ chiếu Cho phép nhập dạng chuỗi gồm 20 ký tự (Chỉ sử dụng ở ND70) |
| BuyerBudgetCode | string | | Mã số đơn vị có quan hệ với Ngân sách (gồm 7 ký tự). Khi nhập MSĐVCQHVNS người mua thì bắt buộc nhập Tên đơn vị, Địa chỉ (Chỉ sử dụng ở ND70) |
| BuyerSalesChannel | string | | Kênh bán hàng, tối đa 255 ký tự |
| BuyerShopName | string | | Tên gian hàng, tối đa 255 ký tự |
| BuyerOrderCode | string | | Mã đơn hàng, tối đa 255 ký tự |
| Dữ liệu về tổng tiền | | | |
| TotalSaleAmountOC | decimal | x | Tổng số tiền bán hàng chưa thuế, chưa chiết khấu - nguyên tệ =Sum(AmountOC, itemType = 1) - Sum(AmountOC, itemType = 3) |
| TotalSaleAmount | decimal | x | Tổng số tiền bán hàng - quy đổi = TotalSaleAmountOC * ExchangeRate |
| TotalDiscountAmountOC | decimal | x | Tổng số tiền chiết khấu - nguyên tệ =Sum(DiscountAmountOC, itemType= 1) + Sum(AmountOC, itemType= 3) |
| TotalDiscountAmount | decimal | x | Tổng số tiền chiết khấu - quy đổi = TotalDiscountAmountOC* ExchangeRate |
| TotalAmountWithoutVATOC | decimal | x | Tổng số tiền chưa bao gồm VAT, đã trừ chiết khấu - nguyên tệ = Sum(AmountWithoutVATOC, itemtype =1) - Sum(AmountWithoutVATOC, itemtype =3) |
| TotalAmountWithoutVAT | decimal | x | Tổng số tiền chưa bao gồm VAT - quy đổi = TotalAmountWithoutVATOC * ExchangRate |
| TotalVATAmountOC | decimal | x | Tổng số tiền thuế - nguyên tệ =Sum(VATAmountOC, itemType = 1) - Sum(VATAmountOC, itemType =3) |
| TotalVATAmount | decimal | x | Tổng số tiền thuế - quy đổi =TotalVATAmountOC * ExchangRate |
| TotalAmountOC | decimal | x | Tổng tiền thanh toán - nguyên tệ = TotalAmountWithoutVATOC + TotalVATAmountOC |
| TotalAmount | decimal | x | Tổng tiền thanh toán - quy đổi = TotalAmountOC * ExchangRate |
| TotalAmountInWords | string | x | Tổng số tiền bằng chữ (không truyền sẽ lấy theo đọc tiền bằng chữ do MISA quy định) |
| TotalAmountInWordsByENG | string | | Tổng tiền bằng chữ tiếng anh |
| TotalAmountInWordsUnsignNormalVN | string | | Số tiền bằng chữ không dấu |
| | | | |
| Dữ liệu về trường mở rộng | | | |
| CustomField1 | string | | Trường tuỳ chỉnh 1 |
| CustomField2 | string | | Trường tuỳ chỉnh 2 |
| CustomField3 | string | | Trường tuỳ chỉnh 3 |
| CustomField4 | string | | Trường tuỳ chỉnh 4 |
| CustomField5 | string | | Trường tuỳ chỉnh 5 |
| CustomField6 | string | | Trường tuỳ chỉnh 6 |
| CustomField7 | string | | Trường tuỳ chỉnh 7 |
| CustomField8 | string | | Trường tuỳ chỉnh 8 |
| CustomField9 | string | | Trường tuỳ chỉnh 9 |
| CustomField10 | string | | Trường tuỳ chỉnh 10 |
| Dữ liệu về điện/nước (sử dụng với hóa đơn điện nước) - Chỉ sử dụng với hóa đơn đặc thù | | | |
| PeriodName | string | | Kỳ thanh toán (sử dụng với hóa đơn điện/nước) |
| PeriodFromDate | DateTime | | Từ ngày |
| PeriodToDate | DateTime | | Đến ngày |
| NewIndex | decimal | | Chỉ số mới |
| OldIndex | decimal | | Chỉ số cũ |
| AmountOfConsumption | decimal | | Tổng điện tiêu thụ (sử dụng với hóa đơn điện) |
| WaterUsed | decimal | | Tổng số nước thiêu thụ (sử dụng với hóa đơn nước) |
| EnvironmmentFeeRate | decimal | | % Phí bảo vệ môi trường |
| EnvironmmentFeeAmount | decimal | | Tiền phí bảo vệ môi trường |
| ClockInfos | List | | Danh sách đồng hồ |
| Dữ liệu về khách sạn (sử dụng với hóa đơn khách sạn) - Chỉ sử dụng với hóa đơn đặc thù | | | |
| CheckIn | DateTime | | Ngày đến |
| CheckOut | DateTime | | Ngày đi |
| ExciseTaxRate | decimal | | thuế suất tiêu thụ đặc biệt |
| ServiceFeeRate | decimal | | Max của ServiceFeeRate ở Details |
| ServiceAmountOC | decimal | | Tổng tiền phí dịch vụ - nguyên tệ |
| ServiceAmount | decimal | | Tổng tiền phí dịch vụ - quy đổi |
| ExciseTaxRate | decimal | | Max của ExciseTaxRate ở Details |
| ExciseTaxAmountOC | decimal | | Tổng tiền thuế TTDB - nguyên tệ |
| ExciseTaxAmount | decimal | | Tổng tiền thuế TTDB - quy đổi |
| AccountObjectIdentificationNumber | string | | Căn cước công dân |
| Dữ liệu về hóa đơn Điều chỉnh/thay thế (chỉ bổ sung nếu phát hành hóa đơn thay thế/ điều chỉnh) | | | |
| ReferenceType | int | | Tính chất hóa đơn 1: thay thế 2: điều chỉnh |
| OrgInvoiceType | int | | Loại hóa đơn bị thay thế/điều chỉnh 1: Hóa đơn NĐ 123 3: Hóa đơn NĐ 51 |
| OrgInvTemplateNo | string | | Mẫu số hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvTemplateNo = 1 (ký hiệu đầu tiên) |
| OrgInvSeries | string | | Ký hiệu hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvSeries = C24MAA (bỏ ký hiệu đầu tiên) |
| OrgInvNo | string | | Số hóa đơn bị thay thế/điều chỉnh |
| OrgInvDate | string | | Ngày hóa đơn bị thay thế/điều chỉnh |
| InvoiceNote | string | | Lý do thay thế/điều chỉnh |
| Dữ liệu về Phiếu xuất kho (chỉ bổ sung thêm khi phát hành PXK) - Chỉ sử dụng với hóa đơn là PXK | | | |
| StockOutLegalName | string | | Tên (Tên người xuất hàng) |
| StockOutTaxCode | string | | Mã số thuế (MST người xuất hàng) |
| InternalCommand | string | | Lệnh điều động nội bộ |
| StockOutAddress | string | | Địa chỉ (Địa chỉ kho xuất hàng) |
| TransporterName | string | | Tên người vận chuyển |
| Transport | string | | Phương tiện vận chuyển |
| StockOutFullName | string | | Họ và tên người xuất hàng |
| TransportContractCode | string | | Hợp đồng số (Hợp đồng vận chuyển) |
| StockInLegalName | string | | Tên (Tên người nhận hàng) |
| StockInTaxCode | string | | Mã số thuế (Mã số thuế người nhận hàng) |
| StockInFullName | string | | Họ và tên người nhận hàng |
| StockInAddress | string | | Địa chỉ (Địa chỉ kho nhận hàng) |
| ContractCode | string | | Mã số thuế (MST người xuất hàng) |
| ContractDate | DateTime | | Hợp đồng kinh tế ngày |
| InternalCommandNo | string | | Lệnh điều động số |
| InternalCommandOwner | string | | Lệnh điều động của |
| InternalCommandDate | DateTime | | Lệnh điều động ngày |
| JournalMemo | string | | Về việc |
| StockTotalAmountOC | decimal | | Tổng tiền xuất kho nguyên tệ |
| StockTotalAmount | decimal | | Tổng tiền xuất kho quy đổi |
| Dữ liệu về đối tượng liên quan | | | |
| OriginalInvoiceDetail | List | x | Danh sách hàng hóa (được mô tả theo danh sách bên dưới) |
| TaxRateInfo | List | x (bắt buộc với hóa đơn GTGT) | Danh sách tổng hợp thuế suất (được mô tả theo danh sách bên dưới) |
| OptionUserDefined | OptionUserDefined | x (nếu không truyền sẽ lấy mặc định = 0) | Thông tin thiết lập số thập phân (được mô tả theo danh sách bên dưới) |
| OtherInfo | List | Chỉ sử dụng với hóa đơn đặc thù | Danh sách thông tin khác (được mô tả theo danh sách bên dưới) |
| FeeInfo | List | Chỉ sử dụng với hóa đơn đặc thù | Danh sách phí khác (được mô tả theo danh sách bên dưới) |
- OriginalInvoiceDetail (dữ liệu dòng hàng hóa, dịch vụ)
| Tên trường | Kiểu dữ liệu | Bắt buộc | Diễn giải |
| Dữ liệu chung về hàng hóa | | | |
| ItemType | integer | x | Loại hàng hóa 1: Hàng hóa thường 2: Khuyến mại 3: Dòng hàng Chiết khấu thương mại 4: Ghi chú/diễn giải 5: Hàng hóa đặc thù vận tải |
| SortOrder | integer | x | STT của dòng hàng (null với ItemType = 3 hoặc ItemType = 4) (bắt đầu từ 1) |
| LineNumber | integer | x | Vị trí của dòng hàng (bắt đầu từ 1) |
| ItemCode | string | | Mã hàng hóa |
| ItemName | string | x | Tên hàng hóa |
| UnitName | string | | Đơn vị tính |
| ExpiryDate | DateTime | | Hạn sử dụng Định dạng: yyyy-MM-dd |
| ChassisNumber | string | | Số khung |
| EngineNumber | string | | Số máy |
| LotNo | string | | Số lô |
| Dữ liệu về tiền hàng | | | |
| Quantity | decimal | x | Số lượng |
| UnitPrice | decimal | x | Đơn giá trước thuế, trước chiết khấu |
| AmountOC | decimal | x | Thành tiền trước thuế, trước chiết khấu - nguyên tệ (Quantity*UnitPrice) |
| Amount | decimal | x | Thành tiền trước thuế, trước chiết khấu - quy đổi Amount = AmountOC * ExchangeRate |
| DiscountRate | decimal | x | Tỷ lệ chiết khấu |
| DiscountAmountOC | decimal | x | Tiền chiết khấu - nguyên tệ (AmountOC*DiscountRate/100) |
| DiscountAmount | decimal | x | Tiền chiết khấu - quy đổi DiscountAmount = DiscountAmountOC * ExchangeRate |
| AmountWithoutVATOC | decimal | x | Thành tiền sau chiết khấu - nguyên tệ (AmountOC - DiscountAmountOC) |
| AmountWithoutVAT | decimal | x | Thành tiền sau chiết khấu - quy đổi AmountWithoutVAT = AmountWithoutVATOC * ExchangeRate |
| VATRateName | string | x | Loại thuế suất: KCT: không chịu thuế KKKNT: kê khai nộp thuế 0%: thuế suất 0% 5%: thuế suất 5% 8%: thuế suất 8% 10%: thuế suất 10% KHAC:x%: loại thuế suất khác (Ví dụ: KHAC:3.5%) Lưu ý: nếu là dòng ghi chú, diễn giải “ItemType”: 4 thì “VATRateName”: null |
| VATAmountOC | decimal | x | Tiền thuế - nguyên tệ (AmountWithoutVATOC*VATRate/100) |
| VATAmount | decimal | x | Tiền thuế - quy đổi VATAmount = VATAmountOC * ExchangeRate |
| WageAmount | decimal | | Tiền công - quy đổi WageAmount = WageAmountOC * ExchangeRate |
| WageAmountOC | decimal | | Tiền công - nguyên tệ |
| WagePriceAmount | decimal | | Đơn giá công |
| WagePriceDiscountAmount | decimal | | Chiết khấu đơn giá công |
| WageDiscountAmountOC | decimal | | Chiết khấu tiền công - nguyên tệ |
| InWards | decimal | | Thực nhập (dùng với PXK) |
| Dữ liệu về thuế TTDB - Chỉ sử dụng với hóa đơn đặc thù | | | |
| ExciseTaxAmountOC | decimal | | Tiền phí tiêu thụ đặc biệt - nguyên tệ ((AmountOC - DiscountAmountOC + ServiceAmountOC) * ExciseTaxRate)/100 |
| ExciseTaxAmount | decimal | | Tiền phí tiêu thụ đặc biệt - quy đổi ExciseTaxAmount = ExciseTaxAmountOC * ExchangeRate |
| ExciseTaxRate | decimal | | % phí tiêu thụ đặc biệt |
| UnitPriceAfterExciseVAT | decimal | | Đơn giá sau thuế tiêu thụ đặc biệt |
| AmountAfterExciseTaxOC | decimal | | Thành tiền sau thuế tiêu thụ đặc biệt - nguyên tệ |
| AmountAfterExciseTax | decimal | | Thành tiền sau thuế tiêu thụ đặc biệt - quy đổi AmountAfterExciseTax = AmountAfterExciseTaxOC * ExchangeRate |
| Dữ liệu về Phí dịch vụ - Chỉ sử dụng với hóa đơn đặc thù khách sạn | | | |
| ServiceAmountOC | decimal | | Tiền phí phục vụ - nguyên tệ ((AmountOC - DiscountAmountOC) * ServiceFeeRate)/100 |
| ServiceAmount | decimal | | Tiền phí phục vụ - quy đổi ServiceAmount = ServiceAmountOC * ExchangeRate |
| ServiceFeeRate | decimal | | % phí phục vụ |
- TaxRateInfo (tổng hợp thuế suất)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| VATRateName | string | Loại thuế suất: KCT: không chịu thuế KKKNT: không kê khai nộp thuế 0%: thuế suất 0% 5%: thuế suất 5% 8%: thuế suất 8% 10%: thuế suất 10% KHAC:x%: loại thuế suất khác (Ví dụ: KHAC:3.5%) |
| AmountWithoutVATOC | decimal | Tổng tiền trước thuế của dòng hàng =(Sum(AmountWithoutVATOC, itemtype =1) - Sum(AmountWithoutVATOC, itemtype =3)) |
| VATAmountOC | decimal | Tổng tiền thuế của dòng hàng (Sum(VATAmountOC, itemType = 1) - Sum(VATAmountOC, itemType =3)) |
- OtherInfo (thông tin khác)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| FieldName | string | Tên loại thông tin khác |
| DataType | string | Kiểu dữ liệu |
| FieldValue | string | Dữ liệu |
- FeeInfo (phí khác)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| FeeName | string | Tên loại phí |
| FeeAmountOC | decimal | Tiền phí |
- ClockInfo (thông tin về đồng hồ nước)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| ClockOrder | int | STT dòng mặt hàng (bắt đầu từ 1) |
| ClockCode | string | Mã đồng hồ |
| ClockSeri | string | Seri đồng hồ |
| LastIndex | decimal | Chỉ số mới |
| FirstIndex | decimal | Chỉ số cũ |
| Coefficient | decimal | Hệ số của đồng hồ |
| RefuelerNo | string | Xe tra nạp |
| LotNo | string | Số lô với hóa đơn thuốc |
| StartMeter | decimal | Số công tơ đầu |
| EndMeter | decimal | Số công tơ cuối |
| Temperature | decimal | Nhiệt độ |
| Density | decimal | Tỉ trọng |
| Gallon | decimal | Gallon |
| Liters | decimal | Số lít |
| ClockStatus | int | Trạng thái của đồng hồ (1 là thay mới đồng hồ => truyền thêm thông tin đồng hồ cũ vào các trường có Old) |
| ClockCodeOld | string | Mã đồng hồ cũ |
| ClockSeriOld | string | Seri đồng hồ cũ |
| LastIndexOld | decimal | Chỉ số mới của đồng hồ cũ |
| FirstIndexOld | decimal | Chỉ số cũ của đồng hồ cũ |
| CoefficientOld | decimal | Hệ số của đồng hồ cũ |
- OptionUserDefined (thiết lập người dùng - hiển thị thập phân của tiền)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| MainCurrency | string | Mặc định luôn là VND |
| QuantityDecimalDigits | string | Số chữ số thập phân của số lượng |
| UnitPriceOCDecimalDigits | string | Số chữ số thập phân của đơn giá - nguyên tệ |
| UnitPriceDecimalDigits | string | Số chữ số thập phân của đơn giá - quy đổi |
| AmountOCDecimalDigits | string | Số chữ số thập phân của các loại dữ liệu tiền - nguyên tệ |
| AmountDecimalDigits | string | Số chữ số thập phân của các loại tiền sau tính toán - quy đổi |
| CoefficientDecimalDigits | string | Số chữ số thập phân của loại phần trăm |
| ExchangRateDecimalDigits | string | Số chữ số thập phân của tỷ giá |
- PublishInvoiceData (Dữ liệu phát hành)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| RefID | string | Mã tham chiếu (truyền đúng RefID của hóa đơn ở bước khởi tạo XML) |
| TransactionID | string | Mã tra cứu (lấy ở bước tạo XML) |
| InvSeries | string | Ký hiệu hóa đơn (lấy ở bước tạo XML) |
| InvoiceData | string | Dữ liệu hóa đơn (dưới dạng XML đã ký ở bước ký) |
| IsInvoiceCalculatingMachine | boolean | Key đánh dấu hóa đơn có phát hành qua máy tính tiền không True: có |
| IsSendEmail | boolean | Có gửi hóa đơn khi phát hành thành công không |
| ReceiverName | string | Tên người nhận email |
| ReceiverEmail | string | Địa chỉ người nhận email, phân tách bằng ký tự ';' (dấu chấm phảy) |
- InvoiceStatus (trạng thái hóa đơn)
| Tên trường | Kiểu dữ liệu | Diễn giải |
| RefID | string | Mã tham chiếu hóa đơn |
| InvSeries | string | Ký hiệu hóa đơn |
| InvTempl | string | Mẫu số hóa đơn |
| BuyerName | string | Tên đơn vị người mua |
| BuyerTaxCode | string | Mã số thuế người mua |
| BuyerCode | string | Mã người mua |
| BuyerFullName | string | Họ tên người mua |
| TransactionID | string | Mã tra cứu hóa đơn |
| PublishStatus | int | Trạng thái phát hành hóa đơn 1: Đã phát hành |
| EInvoiceStatus | int | Trạng thái hóa đơn: 1: hóa đơn gốc 2: hóa đơn bị hủy 3: hóa đơn thay thế 5: hóa đơn điều chỉnh |
| RefInvoiceStatus | int | Trạng thái hóa đơn liên quan: 3: hóa đơn thay thế 5: hóa đơn điều chỉnh - Nếu RefInvoiceStatus <> 0, thì kiểm tra thêm EInvoiceStatus = 1 để xác định hóa đơn đó là: Bị thay thế hoặc Bị điều chỉnh Ví dụ: - nếu RefInvoiceStatus: 3 và EInvoiceStatus: 1 => Hóa đơn bị thay thế - nếu RefInvoiceStatus: 5 và EInvoiceStatus: 1 => Hóa đơn bị điều chỉnh |
| ReferenceType | int | Tính chất hóa đơn 0: Gốc 1: Thay thế 2: Điều chỉnh 5: Chiết khấu thương mại |
| InvoiceCode | string | Mã của CQT |
| SourceType | string | Nguồn dữ liệu hệ thống phát hành |
| SendTaxStatus | int | Trạng thái gửi CQT: 0: Chưa gửi CQT 1: Đã gửi CQT 2: HĐ hợp lệ (Thuế chấp nhận) 3: HĐ không hợp lệ (thuế từ chối) 4: TĐ không hợp lệ |
| PublishedTime | DateTime | Thời gian phát hành |
| InvNo | string | Số hóa đơn |
| ReceiverStatus | int | Trạng thái nhận hóa đơn của người mua 0: chưa nhận 1: đã nhận |
| IsSendMail | bool | Có gửi email cho người mua không |
- Chứng thư số
| Tên trường | Kiểu dữ liệu | Diễn giải |
| TaxCode | string | Mã số thuế của Chứng thư số |
| CertificateSN | string | Mã chứng thư số (sử dụng ở bước phát hành) |
| UserName | string | Tài khoản Chứng thư số |
| AuthOrganizeName | string | Tên đơn vị chủ thể của Chứng thư số |
| EffectiveTime | DateTime | Thời gian bắt đầu có hiệu lực |
| ExpirationTime | DateTime | Thời gian hết hiệu lưc |

**Body ví dụ**
```json
{
    "FromDate": "2025-11-01", 
    "ToDate": "2025-11-30", 
    "Skip": 0, 
    "Take": 100,
    "ListInvTemplate": [] 
}

```

## Biên lai điện tử

### Biên lai điện tử — Lấy token biên lai

`POST /receipt123/token`  (item=postreceipt123token)

Lấy access token dùng cho các API Receipt123. AppID được gán từ header ClientID. Đi qua filter [Gettoken]. Không cần Authorization.


**Query**

- `taxcode` (string) **bắt buộc** — Mã số thuế của người phát hành biên lai. _vd: 0123456789_
- `username` (string) **bắt buộc** — Email/số điện thoại đăng nhập MeInvoice. _vd: user@example.com_
- `password` (string) **bắt buộc** — Mật khẩu tài khoản MeInvoice. _vd: ****_

**Response**

- `Success` (bool)  — Trạng thái request.
- `Data` (string)  — Access token trả về.
- `ErrorCode` (string)  — Mã lỗi nếu có.
- `Errors` (string[])  — Chi tiết lỗi.
- `CustomData` (string)  — Thông tin khác.

**Header**

- `Content-Type` (string) **bắt buộc** — application/json
- `ClientID` (string (Guid)) **bắt buộc** — ClientID subscription do MISA cấp. Đặt vào AppID nội bộ.
- `ClientSecret` (string) **bắt buộc** — ClientSecret subscription do MISA cấp.

**Body ví dụ**
```json
{
    "taxcode": "mã số thuế",
    "username": "email/sđt",
    "password": "mật khẩu"
}
```

### Biên lai điện tử — Lấy danh sách mẫu biên lai

`GET /receipt123/templates`  (item=getreceipt123templates)

Lấy danh sách mẫu biên lai khả dụng theo mã số thuế công ty (CompanyTaxCode). Yêu cầu Bearer token.


**Response**

- `Success` (bool)  — true = thành công.
- `Data` (ReceiptTemplate[])  — Danh sách mẫu biên lai: TemplateCode, TemplateName, InvType.
- `ErrorCode` (string)  — Mã lỗi.
- `Errors` (string[])  — Chi tiết lỗi.

**Header**

- `Content-Type` (string) **bắt buộc** — application/json
- `Authorization` (string) **bắt buộc** — Bearer token (lấy từ /receipt123/token). _vd: Bearer eyJhbGci..._
- `ClientID` (string (Guid)) **bắt buộc** — ClientID subscription.

### Biên lai điện tử — Phát hành biên lai

`POST /receipt123`  (item=postreceipt123)

Phát hành biên lai điện tử AllInOne. Body là InvoiceParameter. Yêu cầu Bearer token + ClientID.


**Query**

- `SignType` (int) **bắt buộc** — 2 = HSM.
- `InvoiceData` (List<InvoiceData>) **bắt buộc** — Danh sách biên lai phát hành - Xem mô tả InvoiceData

**Response**

- `Success` (bool)  — true = phát hành thành công.
- `ErrorCode` (string)  — Mã lỗi (ServiceErrorCode).
- `DescriptionErrorCode` (string)  — Mô tả lỗi tiếng Việt.
- `Data` (object)  — Thông tin biên lai đã phát hành (TransactionID, InvNo...).

**Header**

- `Content-Type` (string) **bắt buộc** — application/json
- `Authorization` (string) **bắt buộc** — Bearer token. _vd: Bearer eyJhbGci..._
- `ClientID` (string (Guid)) **bắt buộc** — ClientID subscription.

**Mô tả đối tượng InvoiceData**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| Dữ liệu chung | | |
| RefID | guid | Mã tham chiếu của hóa đơn (check trùng theo key này, lưu lại để xử lý nghiệp vụ về sau) |
| InvSeries | string | Ký hiệu hóa đơn |
| InvDate | string | Ngày phát hành hóa đơn (định dạng yyyy-MM-dd) |
| InvoiceName | string | Tên hóa đơn |
| CurrencyCode | string | Mã tiền tệ |
| ExchangeRate | decimal | Tỷ giá |
| PaymentMethodName | string | Hình thức thanh toán |
| IsInvoiceSummary | boolean | True: nếu hóa đơn gửi theo bảng tổng hợp (đối với hóa đơn không mã, lấy từ api template) |
| ReceiptCode | string | Mã lệ phí |
| ReceiptName | string | Tên lệ phí |
| IsSendEmail | bool | Có gửi email khi phát hành thành công không |
| ReceiverName | string | Tên người nhận email |
| ReceiverEmail | string | Địa chỉ nhận email, phân tách bởi dấu ; (chấm phảy) |
| SellerShopCode | string | Mã cửa hàng |
| SellerShopName | string | Tên cửa hàng |
| Dữ liệu về người mua | | |
| BuyerCode | string | Mã của người mua |
| BuyerLegalName | string | Tên đơn vị |
| BuyerTaxCode | string | Mã số thuế của người mua |
| BuyerAddress | string | Địa chỉ của người mua |
| BuyerFullName | string | Họ và tên của người mua |
| BuyerPhoneNumber | string | Số điện thoại của người mua |
| BuyerEmail | string | Email của người mua (chỉ được phép 1 email) |
| BuyerBankAccount | string | Số tài khoản ngân hàng của người mua |
| BuyerBankName | string | Tên ngân hàng của người mua |
| BuyerIDNumber | string | Số định danh cá nhân Một chuỗi gồm 12 ký tự dạng số, không validate theo cấu trúc chi tiết , Không bắt buộc (Chỉ sử dụng ở ND70) |
| BuyerPassport | string | Số hộ chiếu Cho phép nhập dạng chuỗi gồm 20 ký tự (Chỉ sử dụng ở ND70) |
| BuyerBudgetCode | string | Mã số đơn vị có quan hệ với Ngân sách (gồm 7 ký tự). Khi nhập MSĐVCQHVNS người mua thì bắt buộc nhập Tên đơn vị, Địa chỉ (Chỉ sử dụng ở ND70) |
| Dữ liệu về tổng tiền | | |
| TotalSaleAmountOC | decimal | Tổng số tiền bán hàng chưa thuế, chưa chiết khấu - nguyên tệ =Sum(AmountOC, itemType = 1) - Sum(AmountOC, itemType = 3) |
| TotalSaleAmount | decimal | Tổng số tiền bán hàng - quy đổi = TotalSaleAmountOC * ExchangeRate |
| TotalDiscountAmountOC | decimal | Tổng số tiền chiết khấu - nguyên tệ =Sum(DiscountAmountOC, itemType= 1) + Sum(AmountOC, itemType= 3) |
| TotalDiscountAmount | decimal | Tổng số tiền chiết khấu - quy đổi = TotalDiscountAmountOC* ExchangeRate |
| TotalAmountWithoutVATOC | decimal | Tổng số tiền chưa bao gồm VAT, đã trừ chiết khấu - nguyên tệ = Sum(AmountWithoutVATOC, itemtype =1) - Sum(AmountWithoutVATOC, itemtype =3) |
| TotalAmountWithoutVAT | decimal | Tổng số tiền chưa bao gồm VAT - quy đổi = TotalAmountWithoutVATOC * ExchangRate |
| TotalVATAmountOC | decimal | Tổng số tiền thuế - nguyên tệ =Sum(VATAmountOC, itemType = 1) - Sum(VATAmountOC, itemType =3) |
| TotalVATAmount | decimal | Tổng số tiền thuế - quy đổi =TotalVATAmountOC * ExchangRate |
| TotalAmountOC | decimal | Tổng tiền thanh toán - nguyên tệ = TotalAmountWithoutVATOC + TotalVATAmountOC |
| TotalAmount | decimal | Tổng tiền thanh toán - quy đổi = TotalAmountOC * ExchangRate |
| TotalAmountInWords | string | Tổng số tiền bằng chữ |
| TotalAmountInWordsByENG | string | Tổng tiền bằng chữ tiếng anh |
| TotalAmountInWordsUnsignNormalVN | string | Số tiền bằng chữ không dấu |
| | | |
| Dữ liệu về trường mở rộng | | |
| CustomField1 | string | Trường tuỳ chỉnh 1 |
| CustomField2 | string | Trường tuỳ chỉnh 2 |
| CustomField3 | string | Trường tuỳ chỉnh 3 |
| CustomField4 | string | Trường tuỳ chỉnh 4 |
| CustomField5 | string | Trường tuỳ chỉnh 5 |
| CustomField6 | string | Trường tuỳ chỉnh 6 |
| CustomField7 | string | Trường tuỳ chỉnh 7 |
| CustomField8 | string | Trường tuỳ chỉnh 8 |
| CustomField9 | string | Trường tuỳ chỉnh 9 |
| CustomField10 | string | Trường tuỳ chỉnh 10 |
| Dữ liệu về hóa đơn Điều chỉnh/thay thế (pending) | | |
| ReferenceType | int | Tính chất hóa đơn 1: thay thế 2: điều chỉnh |
| OrgInvoiceType | int | Loại hóa đơn bị thay thế/điều chỉnh 1: Hóa đơn NĐ 123 3: Hóa đơn NĐ 51 |
| OrgInvTemplateNo | string | Mẫu số hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvTemplateNo = 1 (ký hiệu đầu tiên) |
| OrgInvSeries | string | Ký hiệu hóa đơn bị thay thế/điều chỉnh VD: ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvSeries = C24MAA (bỏ ký hiệu đầu tiên) |
| OrgInvNo | string | Số hóa đơn bị thay thế/điều chỉnh |
| OrgInvDate | string | Ngày hóa đơn bị thay thế/điều chỉnh |
| InvoiceNote | string | Lý do thay thế/điều chỉnh |
| Dữ liệu về đối tượng liên quan | | |
| OriginalInvoiceDetail | List | Danh sách hàng hóa (được mô tả theo danh sách bên dưới) - Xem mô tả OriginalInvoiceDetail |
| OptionUserDefined | OptionUserDefined | Thông tin thiết lập số thập phân (được mô tả theo danh sách bên dưới) - Xem mô tả OptionUserDefined |

**Mô tả đối tượng OriginalInvoiceDetail**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| Dữ liệu chung về hàng hóa | | |
| ItemType | integer | Loại hàng hóa 1: Hàng hóa thường |
| LineNumber | integer | Thứ tự sắp xếp (bắt đầu từ 1) |
| SortOrder | integer | Thứ tự dòng hàng (null với ItemType = 3 hoặc ItemType = 4) (bắt đầu từ 1) |
| ItemCode | string | Mã hàng hóa |
| ItemName | string | Tên hàng hóa |
| UnitName | string | Đơn vị tính |
| Dữ liệu về tiền hàng | | |
| Quantity | decimal | Số lượng |
| UnitPrice | decimal | Đơn giá |
| AmountOC | decimal | Thành tiền trước thuế, trước chiết khấu - nguyên tệ (Quantity*UnitPrice) |
| Amount | decimal | Thành tiền trước thuế, trước chiết khấu - quy đổi |
| DiscountRate | decimal | Tỷ lệ chiết khấu |
| DiscountAmountOC | decimal | Tiền chiết khấu - nguyên tệ (AmountOC*DiscountRate/100) |
| DiscountAmount | decimal | Tiền chiết khấu - quy đổi |
| AmountWithoutVATOC | decimal | Thành tiền sau chiết khấu - nguyên tệ (AmountOC - DiscountAmountOC) |
| AmountWithoutVAT | decimal | Thành tiền sau chiết khấu - quy đổi |
| VATRateName | string | Loại thuế suất: null |
| VATAmountOC | decimal | Tiền thuế - nguyên tệ (AmountWithoutVATOC*VATRate/100) |
| VATAmount | decimal | Tiền thuế - quy đổi |

**Mô tả đối tượng OptionUserDefined**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| MainCurrency | string | Lấy theo thông tin CurrencyCode |
| QuantityDecimalDigits | string | Số chữ số thập phân của số lượng |
| UnitPriceOCDecimalDigits | string | Số chữ số thập phân của đơn giá |
| AmountOCDecimalDigits | string | Số chữ số thập phân của các loại dữ liệu tiền - nguyên tệ |
| AmountDecimalDigits | string | Số chữ số thập phân của các loại tiền sau tính toán - quy đổi |
| CoefficientDecimalDigits | string | Số chữ số thập phân của loại phần trăm |
| ExchangRateDecimalDigits | string | Số chữ số thập phân của tỷ giá |

**Body ví dụ**
```json
{
  "SignType": 2,
  "InvoiceData": [
    {
      "RefID": "532415e1-e8fc-4829-aaf3-de303ca6bfc0",
      "InvoiceType": "0",
      "TemplateCode": null,
      "InvTemplateNo": "EBL02",
      "InvSeries": "26T",
      "InvoiceSeries": null,
      "ReceiptCode": "08",
      "ReceiptName": "Phí mua vé",
      "InvoiceIssuedDate": "2026-03-03",
      "InvDate": "2026-04-07",
      "CurrencyCode": "VND",
      "AdjustmentType": 1,
      "PaymentMethodName": "Tiền mặt",
      "SellerTaxCode": "6868686868-888",
      "SellerLegalName": "Bảo tàng",
      "SellerAddressLine": "123",
      "SellerBankAccount": null,
      "SellerBankName": null,
      "AccountObjectCode": "_WUTS6NC_1",
      "BuyerLegalName": "",
      "BuyerDisplayName": "Khách hàng vãng lai",
      "BuyerTaxCode": "",
      "BuyerAddressLine": "",
      "BuyerPhoneNumber": "",
      "BuyerEmail": "",
      "BuyerBankAccount": null,
      "BuyerBankName": null,
      "OriginalInvoiceDetail": [
        {
          "LineNumber": 1,
          "ItemCode": "04653400-7f1b-48fc-8cad-d62d323f6ae8",
          "ItemName": "Phí giữ Ô tô vãng lai ngày 30/12/2025",
          "UnitName": "lượt",
          "Quantity": 1,
          "Amount": 25000,
          "VatPercentage": null,
          "UnitPrice": 25000,
          "VatAmount": 0,
          "Promotion": false
        }
      ],
      "ExchangeRate": 1,
      "VatPercentage": null,
      "DiscountAmount": 0,
      "TotalVATAmount": 0,
      "TotalAmountWithoutVAT": 25000,
      "TotalAmountWithVAT": 25000,
      "TotalAmountWithVATFrn": 25000,
      "TotalAmountWithVATInWords": "Hai mươi lăm nghìn đồng chẵn.",
      "TotalAmountInWords": "Hai mươi lăm nghìn đồng chẵn.",
      "IsSendEmail": false,
      "ReceiverName": null,
      "ReceiverEmail": null,
      "OptionUserDefined": {
        "MainCurrency": "VND",
        "AmountDecimalDigits": "0",
        "AmountOCDecimalDigits": "0",
        "UnitPriceOCDecimalDigits": "0",
        "UnitPriceDecimalDigits": "0",
        "QuantityDecimalDigits": "0",
        "CoefficientDecimalDigits": "0",
        "ExchangRateDecimalDigits": "0"
      }
    }
  ]
}
```

### Biên lai điện tử — Lấy trạng thái biên lai

`POST /receipt123/status`  (item=postreceipt123status)

Lấy trạng thái phát hành biên lai theo danh sách RefID. Yêu cầu Bearer token + ClientID.


**Query**

- `lstInput` (string[]) **bắt buộc** — Danh sách refid biên lai cần tra cứu trạng thái. _vd: ["9bf7944a-c899-4f3c-87f1-79f1609ced12"]_

**Response**

- `Success` (bool)  — true = thành công.
- `Data` (StatusItem[])  — Trạng thái từng biên lai: TransactionID, StatusCode (1=thành công, 0=đang xử lý, -1=lỗi), ErrorCode, InvNo, InvDate.
- `ErrorCode` (string)  — Mã lỗi.
- `Errors` (string[])  — Chi tiết lỗi.

**Header**

- `Content-Type` (string) **bắt buộc** — application/json
- `Authorization` (string) **bắt buộc** — Bearer token. _vd: Bearer eyJhbGci..._
- `ClientID` (string (Guid)) **bắt buộc** — ClientID subscription.

**Body ví dụ**
```json
["9bf7944a-c899-4f3c-87f1-79f1609ced12"]
```

### Biên lai điện tử — Tải dữ liệu biên lai

`POST /receipt123/Download`  (item=postreceipt123download)

Tải file biên lai (PDF/XML) theo danh sách TransactionID. Query downloadDataType mặc định Pdf. Yêu cầu Bearer token + ClientID.


**Path**

- `downloadDataType` (string)  — Định dạng tải: "Pdf" (mặc định) hoặc "Xml". _vd: Pdf_

**Query**

- `transactionIDList` (string[]) **bắt buộc** — Danh sách TransactionID biên lai cần tải. _vd: ["KJLKHPD2R3E"]_

**Response**

- `Success` (bool)  — true = thành công.
- `Data` (FileData[])  — Dữ liệu file: TransactionID, FileData (base64), FileName, MimeType.
- `ErrorCode` (string)  — Mã lỗi.
- `Errors` (string[])  — Chi tiết lỗi.

**Header**

- `Content-Type` (string) **bắt buộc** — application/json
- `Authorization` (string) **bắt buộc** — Bearer token. _vd: Bearer eyJhbGci..._
- `ClientID` (string (Guid)) **bắt buộc** — ClientID subscription.

**Body ví dụ**
```json
["KJLKHPD2R3E"]
```

## Tạo hóa đơn nháp

### Tạo hóa đơn nháp — Lấy mã xác thực

`POST /invoiceweb/token`  (item=postinvoicewebtoken)

API này cung cấp phương thức lấy Access Token để xác thực (Authentication) và phân quyền (Authorization) khi truy cập các API của MeInvoice webapp.
Để nhận được Access Token, nhà phát triển cần cung cấp thông tin xác thực hợp lệ. Sau khi xác thực thành công, hệ thống sẽ trả về một Access Token, token này sẽ được sử dụng trong các lần gọi API tiếp theo.
MeInvoice sử dụng cơ chế Token Authentication để bảo vệ các tài nguyên của hệ thống. Vì vậy, tất cả các yêu cầu (Request) gửi đến API của MeInvoice đều bắt buộc phải chứa Access Token trong Header Authorization. Hệ thống sẽ kiểm tra tính hợp lệ của token trước khi xử lý yêu cầu.
Việc sử dụng Access Token giúp đảm bảo chỉ các ứng dụng đã được xác thực và được cấp quyền mới có thể truy cập vào các API của MeInvoice.
Giới hạn 10 lượt gọi request/60s


**Query**

- `taxcode` (string) **bắt buộc** — Thông tin mã số thuế _vd: Thông tin mã số thuế_
- `username` (string) **bắt buộc** — Thông tin tài khoản _vd: Thông tin tài khoản _
- `password` (string) **bắt buộc** — Thông tin mật khẩu _vd: Thông tin mật khẩu_

**Response**

- `Success` (string)  — Trạng thái của request sau khi gọi đến API
- `Data` (Object)  — Dữ liệu token trả về
- `Error` (string)  — Mã lỗi trả về nếu có
- `ErrorDescription` (string)  — Mã lỗi trả về nếu có
- `CustomData` (string)  — Thông tin khác

**Header**

- `ClientID` (string) **bắt buộc** — Thông tin được cấp bởi MISA _vd: Thông tin được cấp bởi MISA_
- `ClientSecret` (string) **bắt buộc** — Thông tin được cấp bởi MISA _vd: Thông tin được cấp bởi MISA_
- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_

**Body ví dụ**
```json
{
  "TaxCode": "mã số thuế",
  "UserName": "tài khoản",
  "Password": "mật khẩu"
}
```

### Tạo hóa đơn nháp — Lấy DS mẫu hóa đơn

`POST /invoiceweb/templates`  (item=postinvoicewebtemplates)

API cho phép lấy về danh sách mẫu hóa đơn có thể sử dụng, thông tin cần lấy để truyền vào request của API Tạo hóa đơn nháp
- IPTemplateID truyền vào InvoiceTemplateID
- InvSeries truyền vào InvSeries
Giới hạn 10 lượt gọi request/60s


**Path**

- `invoiceWithCode` (bool) **bắt buộc** — Loại hóa đơn: true-có mã/false-không mã _vd: true_

**Query**

- `TypeInvoice` (int) **bắt buộc** — Loại hóa đơn _vd: 0_
- `TaxCode` (string) **bắt buộc** — mã số thuế _vd: mã số thuế_
- `UserName` (string) **bắt buộc** — tài khoản _vd: tài khoản_
- `Password` (string) **bắt buộc** — mật khẩu _vd: mật khẩu_

**Response**

- `Success` (bool)  — Trạng thái phản hồi của request _vd: true/false_
- `Data` (string)  — Danh sách mẫu trả về dạng string json, cần chuyển đổi thành List đối tượng được mô tả bên dưới
- `Error` (string)  — Mã lỗi trả về của request
- `ErrorDescription` (string)  — Mô tả mã lỗi trả về của request
- `ErrorCode` (List<string>)  — Danh sách mã lỗi

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `ClientID` (string) **bắt buộc** — Thông tin được MISA cung cấp _vd: Thông tin được MISA cung cấp_

**Mô tả đối tượng Mẫu hóa đơn**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| IPTemplateID | string | ID mẫu hóa đơn |
| CompanyID | integer | ID của công ty |
| TemplateName | string | Tên mẫu hóa đơn |
| InvTemplateNo | string | Mẫu số hóa đơn |
| InvSeries | string | Ký hiệu hóa đơn |
| OrgInvSeries | string | Ký hiệu hóa đơn rút gọn |
| TemplateType | integer | Loại mẫu hóa đơn |
| CreatedDate | string | Ngày tạo |
| ModifiedDate | string | Ngày sửa đổi |
| Inactive | boolean | Trạng thái không hoạt động |
| IsInheritFromOldTemplate | boolean | Xác định có kế thừa từ mẫu cũ không |
| IsSendSummary | boolean | Xác định có gửi bảng tổng hợp không |
| IsTemplatePetrol | boolean | Xác định có phải là mẫu hóa đơn xăng dầu không |
| IsMoreVATRate | boolean | Xác định có nhiều mức thuế VAT không |

**Body ví dụ**
```json
{
  "TypeInvoice": 0,
  "TaxCode": "mã số thuế",
  "UserName": "tài khoản",
  "Password": "mật khẩu"
}
```

### Tạo hóa đơn nháp — Lấy DS mẫu vé điện tử

`POST /invoiceweb/templates/ticket`  (item=postinvoicewebtemplatesticket)

API cho phép lấy về danh sách mẫu hóa đơn có thể sử dụng, thông tin cần lấy để truyền vào request của API Tạo hóa đơn nháp
- TicketTemplateID truyền vào InvoiceTemplateID
- InvSeries truyền vào InvSeries
Giới hạn 10 lượt gọi request/60s


**Path**

- `invoiceWithCode` (bool) **bắt buộc** — Loại hóa đơn: true-có mã/false-không mã _vd: true_
- `invoiceCalcu` (bool) **bắt buộc** — Là mẫu vé máy tính tiền: true-có/false-không _vd: true_
- `start` (int)  — Bắt đầu(mặc định = 0) _vd: 0_
- `length` (int)  — Số lượng lấy(tối đa 100, mặc định 20) _vd: 20_

**Response**

- `Success` (bool)  — Trạng thái phản hồi của request _vd: true/false_
- `Data` (string)  — Danh sách mẫu vé trả về dạng string json, cần chuyển đổi thành List đối tượng được mô tả bên dưới
- `Error` (string)  — Mã lỗi trả về của request
- `ErrorDescription` (string)  — Mô tả mã lỗi trả về của request
- `ErrorCode` (List<string>)  — Danh sách mã lỗi

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `ClientID` (string) **bắt buộc** — Thông tin được MISA cung cấp _vd: Thông tin được MISA cung cấp_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token _vd: Bearer token từ POST /auth/token_
- `TaxCode` (string) **bắt buộc** — Mã số thuế _vd: Mã số thuế_

**Mô tả đối tượng Mẫu vé**

| Tên trường | Kiểu dữ liệu | Diễn giải |
| TicketTemplateID | string | ID mẫu hóa đơn (trong JSON) |
| TemplateName | string | Tên mẫu hóa đơn |
| InvSeries | string | Ký hiệu hóa đơn |
| Inactive | boolean | Trạng thái không hoạt động |
| TicketType | integer | Loại vé (trong JSON) |
| TemplateType | integer | Loại mẫu hóa đơn |
| ServiceName | string | Tên dịch vụ (trong JSON, không có trong bảng mẫu) |
| IsInheritFromOldTemplate | boolean | Xác định có kế thừa từ mẫu cũ không |
| IsTicketCode | boolean | (trong JSON, không có trong bảng mẫu) |

### Tạo hóa đơn nháp — Tạo hóa đơn nháp

`POST /invoiceweb/insert`  (item=postinvoicewebinsert)

- Cho phép đẩy các hóa đơn nháp (hóa đơn thô - chưa ký điện tử) lên hệ thống meinvoice web
- API cho phép đẩy hóa đơn nháp theo lô/ 1 request (khuyến nghị tối đa 1 lô là 30 hóa đơn)
- API check trùng hóa đơn theo RefID, do đó mỗi hóa đơn chỉ được gán 1 lần duy nhất 1 RefID
- Xem hóa đơn tại: https://app3.meinvoice.vn/v3/hoa-don
- Xem hóa đơn MTT tại: https://app3.meinvoice.vn/v3/hoa-don-may-tinh-tien


**Query**

- `List<InvoiceData>` (List object) **bắt buộc** — danh sách các hóa đơn nháp

**Response**

- `success` (bool)  — 
- `errorCode` (string)  — mã lỗi nếu có
- `descriptionErrorCode` (string)  — mô tả chi tiết mã lỗi nếu có
- `error` (list string)  — danh sách các lỗi
- `data` (list string)  — danh sách phẩn hồi hóa đơn tạo thành công

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_
- `TaxCode` (string) **bắt buộc** — Mã số thuế _vd: {taxcode}_

**Mô tả InvoiceData (Dữ liệu hóa đơn)**

| Thông tin | Kiểu dữ lệu | Bắt buộc | Diễn giải |
| RefID | string (GUID) | x | Mã tham chiếu của hóa đơn (check trùng theo key này, lưu lại để xử lý nghiệp vụ về sau) - Key tự định nghĩa |
| InvoiceTemplateID | string | x | Lấy từ response API: /templates, tham số IPTemplateID |
| InvSeries | string | x | Lấy từ response API: /templates, tham số InvSeries |
| InvDate | string | x | Ngày phát hành hóa đơn |
| InvNo | string | | Trả về khi hóa đơn đã phát hành |
| AccountObjectTaxCode | string | | Mã số thuế của khách hàng |
| AccountObjectName | string | | Tên đơn vị |
| AccountObjectCode | string | | Mã đơn vị |
| AccountObjectAddress | string | | Địa chỉ đơn vị |
| AccountObjectBankAccount | string | | Số tài khoản ngân hàng của đơn vị |
| AccountObjectBankName | string | | Tên ngân hàng của đơn vị |
| CitizenIDNumber | string | | Số định danh cá nhân Một chuỗi gồm 12 ký tự dạng số, không validate theo cấu trúc chi tiết , Không bắt buộc (Chỉ sử dụng ở ND70) |
| PassportNumber | string | | Số hộ chiếu Cho phép nhập dạng chuỗi gồm 20 ký tự (Chỉ sử dụng ở ND70) |
| RelatedUnitCode | string | | Mã số đơn vị có quan hệ với Ngân sách (gồm 7 ký tự) Khi nhập MSĐVCQHVNS người mua thì validate bắt buộc nhập Tên đơn vị, Địa chỉ (Chỉ sử dụng ở ND70) |
| SellerShopCode | string | | Mã cửa hàng |
| SellerShopName | string | | Tên cửa hàng |
| BuyerSalesChannel | string | | Kênh bán hàng, tối đa 255 ký tự |
| BuyerShopName | string | | Tên gian hàng, tối đa 255 ký tự |
| BuyerOrderCode | string | | Mã đơn hàng, tối đa 255 ký tự |
| ContactName | string | | Họ tên người mua hàng |
| ReceiverEmail | string | | Email của người mua hàng Tối đa 50 ký tự, Thuế chỉ cho phép nhập 1 email người mua hàng. Nếu truyền nhiều email thì sẽ bị thuế từ chối cấp mã |
| ReceiverName | string | | Tên người nhận email |
| ReceiverMobile | string | | Số điện thoại gửi SMS |
| PaymentMethod | string | x | Phương thức thanh toán (TM, CK …) |
| CurrencyCode | string | x | Mã tiền tệ (VND, USD …) |
| DiscountRate | decimal | x | Tỷ lệ chiết khấu |
| ExchangeRate | decimal | x | Tỷ giá |
| TotalSaleAmountOC | decimal | x | Tổng tiền hàng (trước chiết khấu, trước thuế) nguyên tệ |
| TotalSaleAmount | decimal | x | Tổng tiền hàng quy đổi = TotalSaleAmountOC * ExchangeRate |
| TotalDiscountAmountOC | decimal | x | Tổng tiền chiết khấu nguyên tệ |
| TotalDiscountAmount | decimal | x | Tổng tiền chiết khấu quy đổi = TotalDiscountAmountOC * ExchangeRate |
| TotalVATAmountOC | decimal | x | Tổng tiền VAT nguyên tệ |
| TotalVATAmount | decimal | x | Tổng tiền VAT quy đổi = TotalVATAmountOC * ExchangeRate |
| TotalAmountOC | decimal | x | Tổng tiền thanh toán (tổng tiền bao gồm thuế) nguyên tệ |
| TotalAmount | decimal | x | Tổng tiền thanh toán quy đổi = TotalAmountOC * ExchangeRate |
| CreatedDate | Datetime | x | Ngày tạo (lấy theo thời gian hiện tại) |
| CreatedBy | string | | Người tạo |
| ModifiedDate | Datetime | x | Ngày chỉnh sửa (theo thời gian hiện tại) |
| ModifiedBy | string | | Người chỉnh sửa |
| InvoiceDetails | List | x | Danh sách chi tiết hóa đơn |
| Thông tin về hóa đơn điều chỉnh/thay thế | | | |
| EInvoiceStatus | int | x | Trạng thái hóa đơn 1: hóa đơn gốc (mặc định) 3: thay thế 4: điều chỉnh |
| OrgRefID | string | | ID của hóa đơn bị thay thế, hoặc điều chỉnh |
| OrgInvNo | string | x | Số của hóa đơn bị thay thế, hoặc điều chỉnh |
| OrgTransactionID | string | | TransactionID của hóa đơn bị thay thế điều chỉnh |
| OrgInvTemplateNo | string | x | Mẫu số hóa đơn bị thay thế/điều chỉnh VD: Ký hiệu của hóa đơn theo ND123 bị thay thế là 1C24MAA thì OrgInvTemplateNo = 1 (ký tự đầu tiên) |
| OrgInvSeries | string | x | Ký hiệu hóa đơn theo ND123 bị thay thế/điều chỉnh VD: Ký hiệu của hóa đơn bị thay thế là 1C24MAA thì OrgInvSeries = C24MAA (6 ký tự cuối cùng) |
| OrgInvDate | DateTime | x | Ngày của hóa đơn bị thay thế, hoặc điều chỉnh |
| ChangeReason | string | | Lý do thay thế, hoặc điều chỉnh |
| Thông tin mở rộng | | | |
| CustomField | string | | Hỗ trợ trường mở rộng từ CustomField1 -> CustomField10 |
| Thông tin hóa đơn Chiết khấu thương mại (nghiệp vụ tương tự Điều chỉnh hóa đơn, giảm bao nhiêu, truyền âm bấy nhiêu) | | | |
| EInvoiceStatus | int | x | Trạng thái hóa đơn 4: Điều chỉnh hóa đơn (kết hợp cùng key IsTradeDiscountInvoice = true, sẽ tạo hóa đơn chiết khấu) |
| ListNo | string | x | Số bảng kê |
| ListDate | DateTime? | x | Ngày bảng kê |
| IsTradeDiscountInvoice | bool | x | Là hóa đơn chiết khấu thương mại |
| ChangeReason | string | x | Ghi chú |
| Dữ liệu về Phiếu xuất kho (chỉ bổ sung thêm khi phát hành PXK) - Chỉ sử dụng với hóa đơn là PXK | | | |
| StockOutLegalName | string | | Tên (Tên người xuất hàng) |
| StockOutTaxCode | string | | Mã số thuế (MST người xuất hàng) |
| ListFromStockName | string | | Địa chỉ (Địa chỉ kho xuất hàng) |
| TransporterName | string | | Tên người vận chuyển |
| Transport | string | | Phương tiện vận chuyển |
| StockOutFullName | string | | Họ và tên người xuất hàng |
| TransportContractCode | string | | Hợp đồng số (Hợp đồng vận chuyển) |
| StockInFullName | string | | Tên (Tên người nhận hàng) |
| StockInTaxCode | string | | Mã số thuế (Mã số thuế người nhận hàng) |
| StockInFullName | string | | Họ và tên người nhận hàng |
| ListToStockName | string | | Địa chỉ (Địa chỉ kho nhận hàng) |
| ContractCode | string | | Mã số thuế (MST người xuất hàng) |
| ContractDate | DateTime | | Hợp đồng kinh tế ngày |
| ContractCode | string | | Lệnh điều động số |
| ContractOwner | string | | Lệnh điều động của |
| InternalCommandDate | DateTime | | Lệnh điều động ngày |
| JournalMemo | string | | Về việc |
| StockTotalAmountOC | decimal | | Tổng tiền xuất kho nguyên tệ |
| StockTotalAmount | decimal | | Tổng tiền xuất kho quy đổi |
| Thông tin về người mua - Áp dụng với kinh doanh xe | | | |
| Province | String | | Tên tỉnh hoặc thành phố trực thuộc trung ương |
| ProvinceCode | String | | Mã tỉnh hoặc thành phố |
| Ward | String | | Tên xã hoặc phường |
| WardCode | String | | Mã xã hoặc phường |
| BuyerDateOfBirth | String | | Ngày tháng năm sinh của người mua (Định dạng: YYYY-MM-DD) |

**Mô tả InvoiceDetail (dữ liệu dòng hàng hóa, dịch vụ)**

| Thông tin | Kiểu dữ lệu | Bắt buộc | Diễn giải |
| InventoryItemType | integer | x | Tính chất HHDV 0: Hàng hóa/dịch vụ 2: Khuyến mại 3: Ghi chú/diễn giải 4: Chiết khấu thương mại (theo dòng) 6: Hàng hóa đặc thù |
| InventoryItemCode | string | | Mã hàng hóa |
| Description | string | x | Mô tả hàng hóa/ Tên hàng hóa |
| SortOrderView | integer | x | Thứ tự sắp xếp của dòng hàng Null nếu InventoryItemType = 3 hoặc 4 (bắt đầu từ 1) |
| SortOrder | integer | x | Thứ tự hiển thị của dòng hàng (bắt đầu từ 1) |
| UnitName | string | x | Đơn vị tính |
| Quantity | decimal | x | Số lượng |
| UnitPrice | decimal | x | Đơn giá trước thuế, trước chiết khấu |
| AmountOC | decimal | x | Thành tiền hàng nguyên tệ (trước thuế, trước chiết khấu) |
| Amount | decimal | x | Thành tiền hàng quy đổi |
| DiscountRate | decimal | | Tỷ lệ chiết khấu |
| DiscountAmountOC | decimal | | Tiền chiết khấu nguyên tệ |
| DiscountAmount | decimal | | Tiền chiết khấu quy đổi |
| VATRate | int? | x (HD VAT) | Tỷ lệ thuế suất -1: Không chịu thuế -3: Không kê khai nộp thuế -4: Không thuộc phạm vi điều chỉnh của Luật thuế -5: Không tính vào giá tính thuế GTGT 0: Thuế 0% 5: Thuế 5% 8: Thuế 8% 10: Thuế 10% KHAC (truyền null, app sẽ tự tính lại % theo VATAmountOC) |
| VATAmountOC | decimal | x (HD VAT) | Tiền thuế nguyên tệ |
| VATAmount | decimal | x (HD VAT) | Tiền thuế quy đổi |
| InWards | decimal | x (PXK) | Thực xuất |
| WageAmountOC | decimal | | Tiền công nguyên tệ |
| WageAmount | decimal | | Tiền công quy đổi |
| TaxReduction43AmountOC | decimal | | Số tiền giảm thuế nguyên tệ theo NQ218 |
| TaxReduction43Amount | decimal | | Số tiền giảm thuế quy đổi theo NQ218 |
| ExciseTaxRate | decimal | | Thuế suất TTDB |
| ExciseTaxAmountOC | decimal | | Tiền thuế TTDB nguyên tệ |
| ExciseTaxAmount | decimal | | Tiền thuế TTDB quy đổi |
| ServiceFeeRate | decimal | | Phí dịch vụ (%) |
| ServiceAmountOC | decimal | | Tiền phí dịch vụ nguyên tệ |
| ServiceAmount | decimal | | Tiền phí dịch vụ quy đổi |
| LotNo | string | | Số lô |
| ExpireDate | DateTime | | Hạn dùng |
| LicensePlate | string | | Biển kiểm soát |
| EngineNumber | string | | Số máy |
| ChassisNumber | string | | Số khung |
| Thông tin về Xe - Chỉ áp dụng với đặc thù kinh doanh xe (InventoryItemType = 6) | | | |
| AssetType | int? | x | Loại tài sản 1: ô tô 2: mô tô, xe máy |
| AssetCondition | int? | x | Tình trạng 0: Chưa qua sử dụng 1: Đã qua sử dụng |
| QualityCert | string | | Số giấy chứng nhận chất lượng ATKT và BVMT |
| Brand | string | | Tên nhãn hiệu |
| ManufactureYear | string | | Năm sản xuất |
| RegistryCert | String | | Số phiếu kiểm tra chất lượng xuất xưởng |
| Origin | Int | | Xuất xứ (0: Lắp ráp, 1: Nhập khẩu) |
| ManufacturingCountryCode | String | | Mã nước sản xuất (Ví dụ: VN) |
| RegisteredAssetTypeName | String | | Tên loại tài sản đăng ký |
| TradeName | String | | Tên thương mại |
| VehicleModel | String | | Kiểu loại xe |
| EngineSpec | String | | Thể tích làm việc hoặc công suất |
| VehiclePlateNumber | String | | Số biển kiểm soát |
| Thông tin mở rộng | | | |
| CustomFieldxDetail | string | | Hỗ trợ trường mở rộng từ CustomField1Detail -> CustomField10Detail |

**Công thức tính toán dữ liệu trên Detail**

| Dữ liệu | Công thức |
| AmountOC | Quantity * UnitPrice |
| Amount | AmountOC * ExchangeRate |
| DiscountAmountOC | AmountOC * DiscountRate/100 |
| DiscountAmount | DiscountAmountOC * ExchangeRate |
| ServiceAmountOC (chỉ áp dụng với hóa đơn ngành nghề Khách sạn) | ((AmountOC - DiscountAmountOC) * ServiceFeeRate)/100 |
| ServiceAmount (chỉ áp dụng với hóa đơn ngành nghề Khách sạn) | ServiceAmountOC * ExchangeRate |
| ExciseTaxAmountOC (chỉ áp dụng với hóa đơn ngành nghề Khách sạn) | ((AmountOC - DiscountAmountOC + ServiceAmountOC) * ExciseTaxRate)/100 |
| ExciseTaxAmount (chỉ áp dụng với hóa đơn ngành nghề Khách sạn) | ExciseTaxAmountOC* ExchangeRate |
| VATAmountOC | (AmountOC - DiscountAmountOC + ServiceAmountOC + ExciseTaxAmountOC) * VatRate/100 |
| VATAmount | VATAmountOC * ExchangeRate |

**Công thức tính toán trên Master (dựa trên dữ liệu của dòng hàng hóa)**

| Dữ liệu | Công thức |
| TotalSaleAmountOC | Sum(AmountOC, InventoryItemType = 0) - Sum(AmountOC, InventoryItemType = 4) |
| TotalSaleAmount | TotalSaleAmountOC * ExchangeRate |
| TotalDiscountAmountOC | Sum(DiscountAmountOC, InventoryItemType = 0) |
| TotalDiscountAmount | TotalDiscountAmountOC * ExchangeRate |
| TotalVATAmountOC | Sum(VATAmountOC, InventoryItemType = 0) - Sum(VATAmountOC, InventoryItemType = 4) |
| TotalVATAmount | TotalVATAmountOC * ExchangeRate |
| ServiceAmountOC | Sum(ServiceAmountOC) |
| ServiceAmount | ServiceAmountOC * ExchangeRate |
| ExciseTaxAmountOC | Sum(ExciseTaxAmountOC) |
| ExciseTaxAmount | ExciseTaxAmountOC * ExchangeRate |
| TotalAmountOC | TotalSaleAmountOC - TotalDiscountAmountOC + TotalVATAmountOC + ServiceAmountOC + ExciseTaxAmountOC |
| TotalAmount | TotalAmountOC * ExchangeRate |

**Body ví dụ**
```json
[
	{
		"RefID": "116f0f15-bcfc-44a8-b690-2a27726e9f0e",
		"InvSeries": "1C25MAD",
		"InvDate": "2025-09-26T00:00:00+07:00",
		"InvNo": "<Chưa cấp số>",
		"AccountObjectAddress": "******hường Tân Hòa, Thành Phố Biên Hòa, Đồng Nai",
		"ContactName": "N******m_250918RDESVXDX",
		"PaymentMethod": "TM/CK",
		"CurrencyCode": "VND",
		"CurrencyID": "VND",
		"DiscountRate": 1.0,
		"ExchangeRate": 1.0,
		"VATRate": 10,
		"TotalSaleAmountOC": 500000.0,
		"TotalSaleAmount": 500000.0,
		"TotalDiscountAmountOC": 0.0,
		"TotalDiscountAmount": 0.0,
		"TotalVATAmountOC": 42000.0,
		"TotalVATAmount": 42000.0,
		"TotalAmountOC": 542000.0,
		"TotalAmount": 542000.0,
		"CreatedDate": "2025-09-26T00:00:00+07:00",
		"ModifiedDate": "2025-09-26T00:00:00+07:00",
		"InvoiceDetails": [
			{
				"Description": "hàng hóa 01",
				"UnitName": "Chai",
				"Quantity": 1.0,
				"UnitPrice": 100000.0,
				"AmountOC": 100000.0,
				"Amount": 100000.0,
				"DiscountRate": 0.0,
				"DiscountAmountOC": 0.0,
				"DiscountAmount": 0.0,
				"VATRate": 10,
				"VATAmountOC": 10000,
				"VATAmount": 10000,
				"SortOrder": 1,
				"InventoryItemType": 0,
				"SortOrderView": 1
			},
			{
				"Description": "hàng hóa 02",
				"UnitName": "Chai",
				"Quantity": 2.0,
				"UnitPrice": 200000,
				"AmountOC": 400000.0,
				"Amount": 400000.0,
				"DiscountRate": 0.0,
				"DiscountAmountOC": 0.0,
				"DiscountAmount": 0.0,
				"VATRate": 8.0,
				"VATAmountOC": 32000.0,
				"VATAmount": 32000.0,
				"SortOrder": 2,
				"InventoryItemType": 0,
				"SortOrderView": 2
			}
		],
		"InvoiceTemplateID": "df622dde-7ca3-4237-87ff-6a8fb759636a",
		"CustomField1": "610222432",
		"CustomField2": "SPXVN054507204099",
		"CustomField3": "250918RDESVXDX",
		"CustomField4": "SPX Express",
		"CustomField5": "Shopee"
	}
]
```

### Tạo hóa đơn nháp — Xem trước hóa đơn (json)

`POST /invoiceweb/preview`  (item=postinvoicewebpreview)




**Query**

- `Request body` (InvoiceData) **bắt buộc** — Json của hóa đơn cần xem - Xem mô tả InvoiceData _vd: {InvoiceData}_

**Response**

- `Success` (bool)  — Trạng thái phản hồi của request _vd: true/false_
- `Data` (string)  — Dữ liệu hóa đơn dưới dạng base64string
- `Error` (string)  — Mã lỗi trả về của request
- `ErrorDescription` (string)  — Mô tả mã lỗi trả về của request
- `ErrorCode` (List<string>)  — Danh sách mã lỗi

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_
- `TaxCode` (string) **bắt buộc** — Mã số thuế _vd: {taxcode}_

**Mô tả List InvoiceData trong response API**

Mô tả đối tượng InvoiceData trong API Tạo hóa đơn nháp

**Body ví dụ**
```json
{
  "RefID": "116f0f15-bcfc-44a8-b690-2a27726e9f0e",
  "InvSeries": "1C25MAD",
  "InvDate": "2025-09-26T00:00:00+07:00",
  "InvNo": "<Chưa cấp số>",
  "AccountObjectAddress": "******hường Tân Hòa, Thành Phố Biên Hòa, Đồng Nai",
  "ContactName": "N******m_250918RDESVXDX",
  "PaymentMethod": "TM/CK",
  "CurrencyCode": "VND",
  "CurrencyID": "VND",
  "DiscountRate": 1,
  "ExchangeRate": 1,
  "VATRate": 10,
  "TotalSaleAmountOC": 500000,
  "TotalSaleAmount": 500000,
  "TotalDiscountAmountOC": 0,
  "TotalDiscountAmount": 0,
  "TotalVATAmountOC": 42000,
  "TotalVATAmount": 42000,
  "TotalAmountOC": 542000,
  "TotalAmount": 542000,
  "CreatedDate": "2025-09-26T00:00:00+07:00",
  "ModifiedDate": "2025-09-26T00:00:00+07:00",
  "InvoiceDetails": [
    {
      "Description": "hàng hóa 01",
      "UnitName": "Chai",
      "Quantity": 1,
      "UnitPrice": 100000,
      "AmountOC": 100000,
      "Amount": 100000,
      "DiscountRate": 0,
      "DiscountAmountOC": 0,
      "DiscountAmount": 0,
      "VATRate": 10,
      "VATAmountOC": 10000,
      "VATAmount": 10000,
      "SortOrder": 1,
      "InventoryItemType": 0,
      "SortOrderView": 1
    },
    {
      "Description": "hàng hóa 02",
      "UnitName": "Chai",
      "Quantity": 2,
      "UnitPrice": 200000,
      "AmountOC": 400000,
      "Amount": 400000,
      "DiscountRate": 0,
      "DiscountAmountOC": 0,
      "DiscountAmount": 0,
      "VATRate": 8,
      "VATAmountOC": 32000,
      "VATAmount": 32000,
      "SortOrder": 2,
      "InventoryItemType": 0,
      "SortOrderView": 2
    }
  ],
  "InvoiceTemplateID": "df622dde-7ca3-4237-87ff-6a8fb759636a",
  "CustomField1": "610222432",
  "CustomField2": "SPXVN054507204099",
  "CustomField3": "250918RDESVXDX",
  "CustomField4": "SPX Express",
  "CustomField5": "Shopee"
}
```

### Tạo hóa đơn nháp — Xem trước hóa đơn (RefID)

`GET /invoiceweb/viewrefid`  (item=getinvoicewebviewrefid)




**Path**

- `invoiceWithCode` (bool) **bắt buộc** — Loại hóa đơn có mã - true/không mã - false
- `RefID` (string) **bắt buộc** — RefID của hóa đơn đã tạo

**Response**

- `Success` (boo;)  — Trạng thái phản hồi của request _vd: true/false_
- `Data` (string)  — Dữ liệu hóa đơn dạng base64string
- `Error` (string)  — Mã lỗi trả về của request
- `ErrorDescription` (string)  — Mô tả mã lỗi trả về của request
- `ErrorCode` (List<string>)  — Danh sách mã lỗi

**Header**

- `ClientID` (string) **bắt buộc** — Thông tin được MISA cung cấp _vd: Thông tin được MISA cung cấp_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token _vd: Bearer token từ POST /auth/token_
- `TaxCode` (string) **bắt buộc** — Mã số thuế _vd: Mã số thuế_

### Tạo hóa đơn nháp — Lấy DS hóa đơn (RefID)

`POST /invoiceweb/getlist`  (item=postinvoicewebgetlist)

Cho phép lấy thông tin hóa đơn theo RefID (ví dụ hóa đơn đã được phát hành trên meinvoice web rồi, đơn vị muốn lấy thông tin: Số hóa đơn, Mã tra cứu, ... để cập nhật xuống client)
- API cho phép truyền dạng mảng, tối đa là 50 RefID cho 1 lần gọi
- Nếu RefID có trên meinvoice web thì response API sẽ trả về dữ liệu của hóa đơn tương ứng
- Nếu RefID không có trên meinvoice web thì response API sẽ không có dữ liệu trả về
Giới hạn 60 lượt gọi request/60s


**Path**

- `invoiceWithCode` (bool) **bắt buộc** — true: hóa đơn có mã cơ quan thuế, false: hóa đơn không mã

**Query**

- `["Danh sách RefID"]` () **bắt buộc** — danh sách các refid cần lấy thông tin _vd: [           "6a55a225-975d-477b-bfc6-4dd40a2ece62", "73ecff59-27cd-412d-945a-88f05ee7832c" ]_

**Response**

- `success` (bool)  — 
- `errorCode` (string)  — mã lỗi nếu có
- `descriptionErrorCode` (string)  — mô tả chi tiết mã lỗi nếu có
- `error` (list string)  — danh sách các lỗi
- `data` (list InvoiceData)  — danh sách phẩn hồi hóa đơn tạo thành công

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_
- `TaxCode` (string) **bắt buộc** — Mã số thuế _vd: {taxcode}_

**Mô tả List InvoiceData trong response API**

Mô tả đối tượng InvoiceData trong API Tạo hóa đơn nháp

**Body ví dụ**
```json
[
          "6a55a225-975d-477b-bfc6-4dd40a2ece62", "73ecff59-27cd-412d-945a-88f05ee7832c"
]
```

### Tạo hóa đơn nháp — Lấy phân trang HĐ thường

`POST /invoiceweb/paging`  (item=postinvoicewebpaging)

Lấy thông tin danh sách các hóa đơn trả về dưới dạng phân trang
Lưu ý:
- tối đa: 100 hóa đơn cho 1 lần gọi
- khoảng thời gian (from - to) không được quá dài, nếu dữ liệu quá lớn mà khoảng thời gian dài sẽ rất dễ bị timeout. Khuyến nghị lên lọc thời gian 1 ngày (nếu dữ liệu lớn)
Giới hạn 60 lượt gọi request/60s


**Path**

- `invoiceWithCode` (bool) **bắt buộc** — true: hóa đơn có mã cơ quan thuế, false: hóa đơn không mã _vd: false_

**Query**

- `Start` (int) **bắt buộc** — Số lượng bản ghi cần bỏ qua từ đầu tập dữ liệu _vd: 0_
- `Length` (int) **bắt buộc** — Số lượng bản ghi cần lấy sau khi đã bỏ qua skip bản ghi _vd: 100_
- `Sort` (string)  — Thông tin cần sắp xếp
- `FromDate` (string) **bắt buộc** — Từ ngày _vd: "2026-07-01"_
- `ToDate` (string) **bắt buộc** — Đến ngày _vd: "2026-07-31"_
- `PublishStatus` (string) **bắt buộc** — Trạng thái phát hành hóa đơn _vd: "6"_

**Response**

- `success` (bool)  — 
- `errorCode` (string)  — mã lỗi nếu có
- `descriptionErrorCode` (string)  — mô tả chi tiết mã lỗi nếu có
- `error` (list string)  — danh sách các lỗi
- `data` (list InvoiceData)  — danh sách phẩn hồi hóa đơn tạo thành công

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_
- `TaxCode` (string) **bắt buộc** — Mã số thuế _vd: {taxcode}_

**Mô tả các giá trị enum cho tham số PublishStatus**

PublishStatus: 
Hóa đơn có mã thường (invoiceWithCode = true)
0: Chưa phát hành
1: Đang phát hành
2: Phát hành lỗi
4: Chờ cấp mã
5: TĐ không hợp lệ
7: Từ chối cấp mã
Hóa đơn không mã (invoiceWithCode = true)
0: Chưa phát hành
1: Đang phát hành
2: Phát hành lỗi
3: Đã phát hành
Muốn kiểm tra hóa đơn hợp lệ hoàn toàn chưa, check thêm SendToTaxStatus
SendToTaxStatus 
0: Chưa gửi
1: Gửi lỗi
2: Đã cấp mã
3: Từ chối
4: Gửi lỗi

**Mô tả List InvoiceData trong response API**

Mô tả đối tượng InvoiceData trong API Tạo hóa đơn nháp

**Body ví dụ**
```json
{
    "Start": 0, 
    "Length": 100,
    "Sort": "InvDate",
    "FromDate": "2025-07-01", 
    "ToDate": "2025-12-30", 
    "PublishStatus": "3" 
}

```

### Tạo hóa đơn nháp — Lấy phân trang HĐ từ MTT

`POST /invoiceweb/paging/calculating`  (item=postinvoicewebpagingcalculating)

Lấy thông tin danh sách các hóa đơn MTT trả về dưới dạng phân trang
Lưu ý:
- tối đa: 100 hóa đơn cho 1 lần gọi
- khoảng thời gian (from - to) không được quá dài, nếu dữ liệu quá lớn mà khoảng thời gian dài sẽ rất dễ bị timeout. Khuyến nghị lên lọc thời gian 1 ngày (nếu dữ liệu lớn)
- hóa đơn MTT là loại hóa đơn có mã, do đó tham số invoiceWithCode sẽ được gán là true
Giới hạn 60 lượt gọi request/60s


**Path**

- `invoiceWithCode` (bool) **bắt buộc** — true: hóa đơn có mã cơ quan thuế, false: hóa đơn không mã. _vd: true_

**Query**

- `Start` (int) **bắt buộc** — Số lượng bản ghi cần bỏ qua từ đầu tập dữ liệu _vd: 0_
- `Length` (int) **bắt buộc** — Số lượng bản ghi cần lấy sau khi đã bỏ qua skip bản ghi _vd: 100_
- `Sort` (string)  — Thông tin cần sắp xếp
- `FromDate` (string) **bắt buộc** — Từ ngày _vd: "2026-07-01"_
- `ToDate` (string) **bắt buộc** — Đến ngày _vd: "2026-07-31"_
- `PublishStatus` (string) **bắt buộc** — Trạng thái phát hành hóa đơn _vd: "6"_

**Response**

- `success` (bool)  — 
- `errorCode` (string)  — mã lỗi nếu có
- `descriptionErrorCode` (string)  — mô tả chi tiết mã lỗi nếu có
- `error` (list string)  — danh sách các lỗi
- `data` (list InvoiceData)  — danh sách phẩn hồi hóa đơn tạo thành công

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_
- `TaxCode` (string) **bắt buộc** — Mã số thuế _vd: {taxcode}_

**Mô tả các giá trị enum cho tham số PublishStatus**

PublishStatus: 
0: Chưa phát hành
1: Đang phát hành
2: Phát hành lỗi
4: Chờ cấp mã
6: Đã cấp mã
7: Từ chối cấp mã
Muốn kiểm tra hóa đơn hợp lệ hoàn toàn chưa, check thêm SendToTaxStatus
SendToTaxStatus 
0: Chưa gửi
1: Gửi lỗi
2: Đã cấp mã
3: Từ chối
4: Gửi lỗi

**Mô tả List InvoiceData trong response API**

Mô tả đối tượng InvoiceData trong API Tạo hóa đơn nháp

**Body ví dụ**
```json
{
    "Start": 0, 
    "Length": 100,
    "Sort": "InvDate",
    "FromDate": "2025-07-01", 
    "ToDate": "2025-12-30", 
    "PublishStatus": "3" 
}

```

### Tạo hóa đơn nháp — Xóa hóa đơn nháp

`DELETE /invoiceweb/delete`  (item=deleteinvoicewebdelete)

Dùng cho trường hợp đơn vị có đơn hàng bị hoàn hủy hoặc dữ lệu bị sai, muốn xóa các hóa đơn nháp đã đẩy lên meinvoice web trước đó.
Lưu ý:
- chỉ xóa được các hóa đơn "Chưa phát hành" trên meinvoice web, nếu hóa đơn đã phát hành rồi thì không xóa được


**Path**

- `invoiceWithCode` (bool) **bắt buộc** — true: hóa đơn có mã cơ quan thuế, false: hóa đơn không mã
- `refid` (string (Guid)) **bắt buộc** — refid của hóa đơn cần xóa

**Response**

- `success` (bool)  — Trạng thái phản hồi của request - true/false
- `errorCode` (string)  — mã lỗi nếu có
- `descriptionErrorCode` (string)  — mô tả chi tiết mã lỗi nếu có
- `error` (list string)  — danh sách các lỗi
- `data` (list string)  — danh sách phẩn hồi hóa đơn tạo thành công

**Header**

- `Content-Type` (string) **bắt buộc** — application/json _vd: application/json_
- `Authorization` (string) **bắt buộc** — Bearer token từ POST /auth/token. _vd: Bearer eyJ..._
- `ClientID` (string (Guid)	) **bắt buộc** — MISA cung cấp _vd: MISA cung cấp_
- `TaxCode` (string) **bắt buộc** — Mã số thuế _vd: {taxcode}_