Tree Forum - Ant Design 重构版

开发模式（推荐）：

```powershell
Set-Location "D:\Coding\MAXNODE"
npm run dev
```

说明：`npm run dev` 会同时启动后端和 Vite 前端，并自动清理 `3000` / `5173` 端口占用。

API Key（第三方客户端接入）：

- 服务端使用 `.env` 里的 `API_KEY`
- 前端 / 第三方客户端使用 `VITE_API_KEY` 或请求头 `x-api-key`
- Vite 读取 `client/.env`，已内置 `VITE_API_KEY` 默认值
- 本地默认值建议上线时更换成强随机字符串

访问地址：

- 前端页面：http://127.0.0.1:5173/
- 后端接口：http://127.0.0.1:3000/

生产构建：

```powershell
Set-Location "D:\Coding\MAXNODE"
npm run build
npm start
```

说明：`npm run build` 会把 Ant Design 前端构建到 `dist`，`npm start` 会让后端直接托管这个构建结果。

如果你只想快速手动重开前端，也可以继续使用下面这段老指令，但一般不需要了：

```powershell
Set-Location "D:\Coding\MAXNODE"

# 清理占用 3000 端口的旧进程
$conn = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
if ($conn) {
	$procIds = $conn | Select-Object -ExpandProperty OwningProcess -Unique
	foreach ($procId in $procIds) { Stop-Process -Id $procId -Force }
	Write-Host "Killed process IDs: $($procIds -join ', ')"
} else {
	Write-Host "No process using port 3000"
}

# 启动开发服务（保持这个终端不要关闭）
npm run dev
```
