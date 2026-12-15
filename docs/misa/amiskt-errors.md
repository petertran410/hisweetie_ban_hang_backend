# Mã lỗi AMIS Kế toán

| Mã lỗi | Mô tả | Phương án xử lý |
| Exception | Lỗi chưa xác định được nguyên nhân | Liên hệ kênh hỗ trợ của MISA |
| InvalidAppID | Lỗi sai AppID (có thể do đang không sử dụng đúng appid do AMIS kế toán cung cấp cho dự án) | Dùng đúng app_id được cung cấp khi đăng ký, hoặc dúng appi_id của đơn vị đã đăng ký |
| InvalidToken | Lỗi do token không hợp lệ | Thực hiện gọi lại API lấy access_token mới |
| ExpiredToken | Lỗi do token đã hết hạn | Thực hiện gọi lại API lấy access_token mới |
| InvalidParam | Tham số không hợp lệ | Kiểm tra lại tham số đầu vào, xem thêm mô tả ở ErrorMessage |
| IsCreatedVoucher | Đã sinh chứng từ kế toán | Yêu cầu sinh chứng từ đã được Lập chứng từ, muốn thực hiện update thì xóa Chứng từ đã sinh |
| VoucherNotFound | Không tìm thấy đề nghị sinh chứng từ kế toán | Thực hiện tạo mới chứng từ hoặc kiểm tra org_refid đã đúng chưa |
| DBAmisNotConnectDBACT | Chưa thiết lập kết nối với dữ liệu kế toán nào | Kiểm tra thiết lập kết nối tại ứng dụng Amis kế toán |
| InvalidAccessToken | Lỗi do mã truy cập không hợp lệ | Thực hiện gọi lại API lấy access_token mới |
| AppIDDisconnect | Đã ngắt kết nối ứng dụng | app_id đã bị ngắt kết nối, muốn kết nối lại, liên hệ kênh hỗ trợ của MISA |