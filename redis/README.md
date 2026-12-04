# Redis cho POS

Redis đứng cạnh backend, dùng chung cho `app-blue` và `app-green`:

- **Khoá job định kỳ** (`pos:lock:<tên>`): lúc deploy hai slot cùng sống, mỗi job chỉ một slot chạy.
- **Socket.io adapter** (kênh `pos:socket.io#/#…`): sự kiện realtime đi được giữa hai slot.

Postgres vẫn là nơi giữ dữ liệu thật. Redis không giữ phiên đăng nhập, outbox hay dữ liệu nghiệp vụ.

## Hành vi

| Tình huống | Kết quả |
|---|---|
| Chưa đặt `REDIS_URL` | Chạy như trước khi có Redis (job chạy thẳng, socket trong RAM) |
| Redis chạy bình thường | Job giành khoá trước khi chạy; slot kia bỏ lượt |
| Redis treo / sập | Job **bỏ lượt** (sau tối đa 2s), không chạy trùng; outbox vẫn nằm trong Postgres, gửi bù khi Redis lên lại |
| Redis lên lại | Tự nối lại, job chạy bình thường |

Không bọc khoá: 3 job GPS (`gps-ingestor.service.ts`) — đã có lease Postgres riêng.

## Bảo mật

- Mạng `pos-redis-net` tạo bằng `--internal`, chỉ `pos-redis`, `app-blue`, `app-green` tham gia; không `ports:`.
- ACL: tắt user `default`; user `pos-app` chỉ đụng key/kênh `pos:*`, bị chặn nhóm lệnh nguy hiểm.
- `users.acl` chỉ chứa SHA-256 của mật khẩu; mật khẩu thật nằm trong `.env` (`REDIS_APP_PASSWORD`, không commit).
- Container: user `redis`, filesystem chỉ đọc, `cap_drop: ALL`, `no-new-privileges`, giới hạn 512 MB.
- `/api/health` chỉ báo trạng thái Redis cho lệnh gọi từ chính container (localhost).

## Dựng trên server (NAS1)

Làm trong `/volume2/docker/hisweetie_ban_hang_backend`.

1. `git pull` để có `redis/redis.conf` và `redis/users.acl.example`.
2. Tạo mật khẩu, ghi vào `.env`, sinh `users.acl`:

   ```bash
   PW=$(openssl rand -hex 32)
   printf '\nREDIS_APP_PASSWORD=%s\n' "$PW" >> .env && chmod 600 .env
   HASH=$(printf %s "$PW" | sha256sum | cut -d' ' -f1)
   sed "s/MAT_KHAU_SHA256/$HASH/" redis/users.acl.example | grep -v '^#' > redis/users.acl
   chmod 644 redis/users.acl && unset PW HASH
   ```

3. Tạo mạng nội bộ: `docker network create --internal pos-redis-net`
4. Cập nhật `docker-compose.db.yml`, `docker-compose.app.yml`, `deploy-app.sh` (không nằm trong git).
5. Bật riêng Redis: `docker-compose -f docker-compose.db.yml up -d pos-redis`
6. Kiểm tra: `docker exec pos-redis redis-cli --user pos-app --no-auth-warning ping` → `PONG`;
   `… flushall` → `NOPERM`; `docker port pos-redis` → không in gì.
7. `./deploy-app.sh` — phải thấy dòng `<slot> đã nối Redis.`; chạy thêm lần nữa để kiểm tra slot còn lại.

## Gỡ Redis

Xoá dòng `REDIS_URL` ở cả hai slot trong `docker-compose.app.yml` rồi `./deploy-app.sh`: app về chế độ một instance.
Sau đó mới dừng Redis (`docker-compose -f docker-compose.db.yml stop pos-redis`); dừng Redis khi app vẫn còn
`REDIS_URL` thì các job sẽ bỏ lượt cho tới khi Redis lên lại.
