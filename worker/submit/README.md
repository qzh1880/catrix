# Worker端口 ：8787。

## 首次部署
 `worker/submit/deploy.bat`。

## 更新 Worker

拉取，登录Cloudflare，在仓库根目录运行：

```powershell
npx wrangler@4.148.0 deploy -c wrangler.submit.jsonc
```