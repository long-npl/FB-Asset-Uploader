# FB Asset Uploader v3.2

Chrome extension để upload ảnh và video lên Facebook Ads Library trực tiếp từ trình duyệt — không cần tool bên ngoài.

## Tính năng

- **Upload ảnh hàng loạt** — chọn file hoặc cả thư mục, upload lên `/{ad_account}/adimages` qua Graph API
- **Upload video** — hỗ trợ chunked upload (38 MB/chunk) qua resumable upload API của Facebook
- **Project Root validation** — bắt buộc chọn thư mục gốc trước khi upload; tự động chặn file nằm ngoài root
- **Auto-detect thông tin tài khoản** — tự trích xuất `business_id`, `ad_account`, `access_token` từ trang Facebook đang mở
- **Delay upload** — cài được khoảng nghỉ giữa các lần upload để tránh rate limit
- **Retry tự động** — thử lại 1 lần nếu upload thất bại
- **Xuất CSV** — sau khi upload xong tự động tải file CSV gồm `ImageUrl`, `media_hash`, `video_id`, kích thước, thời gian...
- **Widget nổi trên trang** — ngoài popup, còn có widget cố định góc phải màn hình (có thể thu nhỏ/đóng)

## Cài đặt

1. Tải/clone repo này về máy
2. Mở Chrome → `chrome://extensions/`
3. Bật **Developer mode** (góc trên phải)
4. Chọn **Load unpacked** → trỏ vào thư mục `fb_adIMG_ver3.2`
5. Icon extension xuất hiện trên thanh công cụ

> Build đã obfuscate nằm trong thư mục `obfuscator_out_put/` — load thư mục đó nếu muốn dùng bản production.

## Cách dùng

### Upload ảnh

1. Mở trang **Facebook Ads Manager → Asset Library** (trang chứa thông tin tài khoản quảng cáo)
2. Click icon extension hoặc nút tròn xanh góc phải màn hình
3. Click **Select Root** → chọn thư mục gốc chứa ảnh (tên thư mục phải chứa Ad Account ID)
4. Đặt **Delay** (giây) giữa các lần upload (mặc định 1 giây)
5. Click **Select & Upload Image** → chọn file hoặc chọn thư mục
6. Extension upload tuần tự và xuất file CSV khi hoàn tất

### Upload video

1. Chuyển sang tab **Video** trong popup hoặc widget
2. Chọn Project Root (dùng chung với tab Image)
3. Kéo thả hoặc click chọn file video (MP4, MOV, AVI...)
4. Click **Upload video**
5. Video ID được hiển thị ngay và có nút Copy; CSV tự động tải về sau khi xong

## Cấu trúc file CSV xuất ra

### Ảnh (`{timestamp}_{account_id}_fb_adimage_upload.csv`)

| アカウントID | アカウント名 | ファイル名 | ImageUrl | height | width | [入稿用]メディアID | 作成日 | error |
|---|---|---|---|---|---|---|---|---|

### Video (`{timestamp}_{account_id}_fb_video_upload.csv`)

| アカウントID | アカウント名 | ファイル名 | video_id | 解像度 | 長さ | サイズ | 作成日 | error |
|---|---|---|---|---|---|---|---|---|

## Cấu trúc project

```
fb_adIMG_ver3.2/
├── manifest.json           # Chrome extension manifest
├── background.js           # Service worker — chuyển tiếp click icon → content script
├── content.js              # Logic chính: extract FB info, upload ảnh/video, UI widget
├── popup.html              # Giao diện popup extension
├── popup.js                # Logic popup: sync state với content script
├── style.css               # Style cho popup
├── icons/                  # Icon 16/32/48/128px
└── obfuscator_out_put/     # Bản build đã obfuscate (production)
```

## Yêu cầu

- Chrome / Chromium
- Đang đăng nhập Facebook Ads Manager với tài khoản có quyền upload asset
- Trang đang mở phải là trang Asset Library (để extension đọc được token)

## Lưu ý kỹ thuật

- Token được đọc trực tiếp từ DOM của trang Facebook — không lưu trữ hay gửi đến server ngoài
- Project Root validation dùng file signature (`name::size::lastModified`) để khớp file khi đường dẫn tương đối thay đổi
- Video upload dùng 3 pha: `start` → `transfer` (parallel rupload) → `finish`
- Fetch timeout mặc định 30 giây theo Rule 1.6
