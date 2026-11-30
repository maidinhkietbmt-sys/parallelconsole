# Parallel AI Console

Dashboard cục bộ để mở nhiều terminal Codex CLI song song. Mỗi ô ứng với một hồ sơ, có thư mục làm việc, đăng nhập và tiến trình riêng. Bố cục có ba cột trên màn hình rộng và thu gọn trên màn hình nhỏ.

## Chạy ứng dụng

Cần Node.js 22 trở lên và npm. Chạy trên Linux, macOS hoặc WSL2. Trên Windows, mở Ubuntu trong WSL2 rồi chạy các lệnh bên dưới. Đường dẫn dự án trong WSL có dạng `/home/ban/du-an` hoặc `/mnt/c/Users/ban/du-an`.

Tại thư mục chứa `package.json`:

```bash
npm ci
npm start
```

Mở [http://127.0.0.1:4173](http://127.0.0.1:4173). Nút **Chạy demo** mở ba terminal tương tác để thử nhập liệu, dừng phiên và tải lại dashboard. Demo chạy bằng Node.js và mô phỏng terminal tại máy.

Cài Codex CLI để dùng hồ sơ thật:

```bash
npm install -g @openai/codex
codex --version
```

Nếu trình cài `node-pty` cần biên dịch, cài Python 3, `make` và trình biên dịch C/C++ phù hợp với hệ điều hành rồi chạy lại `npm ci`.

## Dùng nhiều tài khoản

1. Bấm **Thêm hồ sơ**. Nhập một tên nhận diện và đường dẫn tuyệt đối tới dự án.
2. Bấm **Đăng nhập** trong ô mới. Làm theo hướng dẫn Codex in ra trong terminal và chọn đúng tài khoản trong trình duyệt. Thực hiện lần lượt nếu đăng nhập bằng trình duyệt vì các phiên OAuth có thể dùng cùng cổng callback.
3. Nếu callback gặp lỗi, chọn **Đăng nhập bằng mã** trong menu dấu ba chấm. Phương thức này cần bật đăng nhập bằng mã thiết bị trong cài đặt bảo mật ChatGPT hoặc trong quyền workspace.
4. Bấm **Mở Codex**. Lặp lại với hồ sơ thứ hai. Gõ trực tiếp vào từng ô. Bấm biểu tượng góc trên bên phải để phóng toàn màn hình.
5. Dùng **Dừng** để kết thúc một tiến trình. Có thể kiểm tra đăng nhập, đăng xuất, sửa tên, đổi thư mục hoặc gỡ hồ sơ trong menu dấu ba chấm.

Mỗi hồ sơ chạy tối đa một tiến trình tại một thời điểm. Tải lại tab vẫn giữ các tiến trình đang chạy và phát lại phần cuối đầu ra đang lưu trong RAM. Khi tắt máy chủ dashboard, các terminal kết thúc. Nếu hai phiên cùng sửa một repo, dùng hai Git worktree và gán một đường dẫn cho mỗi hồ sơ.

## Dữ liệu cục bộ

- Hồ sơ nằm trong `~/.parallel-ai-console/profiles.json`. Codex CLI lưu thông tin xác thực và dữ liệu phiên trong thư mục `codex/<id>` bên dưới thư mục này. Mỗi tiến trình nhận `CODEX_HOME` riêng và dùng chế độ lưu thông tin xác thực dạng file của CLI.
- Ứng dụng mở cổng trên `127.0.0.1` cho người dùng cục bộ. Các tiến trình vẫn chạy bằng cùng tài khoản hệ điều hành. Coi thư mục dữ liệu như thư mục chứa thông tin đăng nhập và dùng dashboard trên máy bạn kiểm soát.
- Thao tác **Gỡ hồ sơ** gỡ ô khỏi dashboard và giữ dữ liệu Codex trên đĩa. Nếu muốn kết thúc đăng nhập, dùng **Đăng xuất** trước khi gỡ.
- Có thể đổi cổng bằng `PORT=4180 npm start`, đổi thư mục dữ liệu bằng `PARALLEL_AI_DATA=/duong/dan/rieng npm start`, hoặc trỏ tới Codex CLI bằng `PARALLEL_AI_CODEX=/duong/dan/toi/codex npm start`. Mỗi máy chủ cần một thư mục dữ liệu riêng nếu chạy đồng thời.
- Phiên bản đầu hỗ trợ Codex CLI và demo. Mỗi phiên sử dụng tài khoản do bạn chọn trong lúc đăng nhập.

## Cấu trúc

| Tệp | Vai trò |
| --- | --- |
| `server.js` | Lưu hồ sơ, mở pseudo-terminal, định tuyến đầu vào và đầu ra qua WebSocket |
| `public/` | Dashboard và terminal xterm.js |
| `demo.js` | Chương trình tương tác chạy trong các terminal demo |

[Tài liệu đăng nhập và lưu thông tin xác thực của Codex](https://developers.openai.com/codex/auth)
