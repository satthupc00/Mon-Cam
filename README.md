# Mon Cam

App quay màn hình cho Windows (giống Bandicam), by Mondiro.

- Màn chính chỉ 2 nút: Chọn vùng quay (Ctrl+PrtSc) và Chọn vùng chụp (PrtSc)
- Ctrl+PrtSc mở khung chờ quay (Quay · Chọn lại), vẫn thao tác được bên dưới; kéo chọn lại vùng (bấm 1 cái = toàn màn hình)
- Xuất MP4 15/30/60 fps hoặc GIF
- Chất lượng Nhẹ · Vừa · Cao · **Rất cao** (quay xong tự phóng x2, máy nào cũng mở được) · **Siêu nét** (4:4:4: chữ nhỏ nét như màn hình; vài trình phát cũ như Windows Media Player không mở được) — mục Edit có nút "Lưu bản thường" để xuất bản dễ mở khi gửi người khác
- Bật/tắt con trỏ chuột, hiệu ứng click, âm thanh máy (trong Cài đặt)
- Hiện phím bấm & click chuột ở 1 góc vùng quay (Cài đặt › Quay phim, mặc định tắt) — lưu ý mật khẩu gõ khi đang quay cũng sẽ hiện
- Tạm dừng / tiếp tục khi đang quay
- Xem lại ngay: cắt thành nhiều đoạn, xoá đoạn (để lại khoảng trống = hình đen), kéo đoạn tự hít vào mép, lăn chuột phóng to timeline, chuột phải kéo để di chuyển; lưu MP4 hoặc xuất GIF
- Crop video (phím C): kéo khung cắt bớt khung hình, khoá tỉ lệ 16:9 · 9:16 · 1:1 · 4:3
- Ghi chú lên video (mũi tên, khung, chữ, bút, tô sáng), in luôn khi lưu
- Kéo thả video bên ngoài (MP4/WebM/MOV/GIF) vào cửa sổ để chỉnh
- Chụp ảnh màn hình (PrtSc) kèm vẽ ghi chú, copy thẳng để dán
- Chạy ở khay hệ thống: tắt cửa sổ vẫn bấm PrtSc được
- Tự cập nhật qua GitHub Releases

## Cài đặt
Vào mục **Releases** của repo, tải `MonCam-Setup-x.y.z.exe` và chạy.

## Phím tắt
| Phím | Việc |
|---|---|
| Ctrl+PrtSc | Chọn vùng & quay · đang quay bấm lại để dừng & lưu |
| PrtSc (hoặc Ctrl+Shift+S) | Chụp ảnh: A mũi tên · L đường thẳng · R khung · T chữ · P bút · B làm mờ · 1 2 3 độ dày nét · Ctrl+Z hoàn tác · Enter/Ctrl+C copy · Ctrl+S lưu + copy |
| Space · S · Del · Ctrl+Z · ← → | Trong màn Xem lại: phát/dừng, cắt tại vạch đỏ, xoá đoạn, hoàn tác, lùi/tới từng khung |
| A · R · T · P · H · 1 2 3 | Trong màn Xem lại: chọn công cụ ghi chú (mũi tên, khung, chữ, bút, tô sáng), độ dày nét |
| C · Enter · Esc | Trong màn Xem lại: bật/tắt Crop, xong |

## Phát hành bản mới
Tăng `version` trong `package.json` và cập nhật `src/whatsnew.json`, rồi push. GitHub Actions sẽ tự build và tạo Release.
