# Kịch bản demo HRM

## Dữ liệu mẫu

Chạy `npm run seed:demo` khi các service đã chạy. Script có thể chạy lại nhiều lần và tạo:

- 40 nhân viên, 5 phòng ban, 3 nhóm chức danh.
- Dữ liệu chấm công trong 3 tháng 09, 10 và 11/2026.
- Đơn nghỉ phép, đơn tăng ca, bảng lương và kỳ lương mẫu.
- Tài khoản `demo01@hrm.local` đến `demo40@hrm.local` và `admin@hrm.local`, mật khẩu `Demo12345!`.

## Luồng trình diễn đề xuất

1. Đăng nhập tài khoản quản trị, mở Tổng quan để xem quy mô nhân sự và thống kê.
2. Mở Chấm công, chọn tháng 2026-10, lọc nhân viên và xuất CSV.
3. Mở Nghỉ phép/Tăng ca để duyệt đơn mẫu; kiểm tra thông báo sau khi có thay đổi.
4. Mở Bảng lương, chọn kỳ 2026-10 đã chốt để xem phiếu lương.
5. Mở Cảnh báo, rà soát thiếu check-out, vắng, đi muộn và tăng ca; đánh dấu cảnh báo đã xử lý.
6. Mở Cấu hình, khai báo CIDR mạng văn phòng, thử chế độ Cảnh báo rồi mới bật Chặn.
7. Dùng Trợ lý HR hỏi: tổng số nhân viên, phòng ban, đơn chờ duyệt, nhân viên cụ thể, tổng lương và số liệu theo tháng.

## Lưu ý

- Không dùng mật khẩu demo trong môi trường thật.
- Nếu chạy seed lại trên dữ liệu đang sử dụng, các bản ghi cùng ID sẽ được cập nhật theo cơ chế migration của từng service.
- Khi trình diễn kiosk khuôn mặt, cần cấp quyền camera trên HTTPS hoặc localhost. Hệ thống hiện không có chế độ `?mock=1`; nếu không có camera thì đánh dấu phần camera là chưa kiểm thử, không trình bày như nhận diện AI thật.
- TÃ i khoáº£n Admin demo: `admin@hrm.local`, máº­t kháº©u `Demo12345!`.
