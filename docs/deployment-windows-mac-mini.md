# 「语读」Windows 笔记本与 Mac mini 无缝双节点部署指南

> 本指南覆盖当前阶段（**Windows 笔记本常驻守护 + Tailscale 内网 HTTPS**）以及未来零改动迁入 **Mac mini 24×7 主节点** 的完整步骤。

## 架构概览

| 节点 | `NODE_PRIORITY` | 守护机制 | 网络暴露 | 协作规则 |
| --- | :---: | --- | --- | --- |
| **Mac mini（未来主节点）** | `10`（优先） | macOS `LaunchAgent` (`KeepAlive=true`) | `tailscale serve --bg http://127.0.0.1:8787` | 租约锁自动抢占 06:00 每日任务 |
| **Windows 笔记本（当前主力）** | `20`（热备） | Task Scheduler 登录触发 + 5 分钟 `IgnoreNew` 巡检 | `tailscale serve --bg http://127.0.0.1:8787` | 主节点离线时唤醒自动补跑，不重复抓取 |

- **安全边界**：始终使用 **Tailscale Serve**（仅限你本人的 Tailnet 设备可访问），**严禁开启 Tailscale Funnel**（公网暴露）。
- **密钥零上云**：`GEMINI_API_KEY` 与 OpenAI 兼容渠道密钥只保存在本机系统钥匙串或权限受限文件（Windows `%LOCALAPPDATA%\yudu\secrets.json` / macOS `~/.config/yudu/secrets.json`），云端仅同步无密钥路由配置。

---

## 一、Windows 笔记本安装（当前环境）

1. 确保 Tailscale 客户端已登录并在线：
   ```powershell
   tailscale status
   ```
2. 执行一键安装脚本（无需管理员权限，自动注册 `YuduWorkerLogon` 与 `YuduWorkerWatchdog` 并开启 Tailscale Serve）：
   ```powershell
   powershell -ExecutionPolicy Bypass -File d:\多学习\scripts\install-windows-worker.ps1
   ```
3. 验证本机与 Tailnet HTTPS 健康检查：
   ```powershell
   Invoke-RestMethod http://127.0.0.1:8787/health
   Get-ScheduledTask -TaskName "YuduWorker*"
   tailscale serve status
   ```
4. 如需卸载或停用守护：
   ```powershell
   powershell -ExecutionPolicy Bypass -File d:\多学习\scripts\uninstall-windows-worker.ps1
   ```

---

## 二、未来无缝迁入 Mac mini（24×7 主节点）

无需修改任何数据库结构或 App 代码，手机端会自动按 `worker_nodes.priority ASC` 优先连上 Mac mini：

1. 在 Mac mini 上克隆仓库，准备 Python 3.13 虚拟环境与 `.env`（复制 Supabase/R2/Gemini 凭据）：
   ```bash
   cd ~/yudu/services/worker
   python3.13 -m venv .venv
   .venv/bin/pip install -e .
   ```
2. 登录同一个 Tailscale 账号并执行 Mac mini 安装脚本（自动写入 `NODE_PRIORITY=10` 与 `LaunchAgent`）：
   ```bash
   bash ~/yudu/scripts/install-mac-mini-worker.sh
   ```
3. 核验节点注册表：在手机/桌面端「设置中心 → 节点与任务」中将同时看到 `mac-*`（优先级 10）与 `win-*`（优先级 20），且每日 06:00 任务受 PostgreSQL 分布式租约保护，只执行一次。

---

## 三、Android 手机零配置自动发现

- **在家或开启 Tailscale 时**：App 启动后静默读取 `worker_nodes`，2 秒内探测优先级最高的在线 HTTPS 节点，支持按需实时翻译、AI 深度追问与手动触发刷新。
- **未开 Tailscale / 离线地铁通勤时**：App 自动无缝降级为「Supabase + `polyglot-sync` 私有云同步模式」，照常读取 72 小时动态杂志、本地播放 `primer.opus` + `narration.opus`、记词入 `fsrs_event_inbox`，回家连上 Tailnet 后 2 分钟内自动由 Worker 回放结算。
