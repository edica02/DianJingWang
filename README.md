# 点睛网学习助手

> 🚀 正风网校自动化学习工具 - 后台挂机，智能刷课

## ✨ 功能

- **8倍速播放** - 自动加速播放，快速完成学时
- **动态调速** - 进度接近完成时自动降速，避免频繁开关窗
- **短视频优化** - 时长<10分钟的课程自动降为2倍速
- **后台运行** - 页面切换到后台仍可继续播放
- **自动跳转** - 一讲完成后自动刷新，播放下一讲
- **弹窗处理** - 自动关闭"继续学习"、查岗等弹窗
- **多窗口防护** - 防止同时打开多个播放窗口

## 📦 安装

### 1. 安装 Tampermonkey

- [Chrome 扩展商店](https://chrome.google.com/webstore/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo)
- [Edge 扩展商店](https://microsoftedge.microsoft.com/addons/detail/tampermonkey/iikmkjmpaadaobahmlepeloendndfphd)
- [Firefox 扩展商店](https://addons.mozilla.org/firefox/addon/tampermonkey/)

### 2. 安装脚本

**方法一：从 GitHub 自动更新（推荐）**

1. 点击 Tampermonkey 图标 → **添加新脚本**
2. 粘贴以下内容：

```javascript
// ==UserScript==
// @name         正风网校-后台挂机终结版
// @namespace    http://tampermonkey.net/
// @version      loader
// @match        *://*.zfwx.com/*
// @grant        unsafeWindow
// @run-at       document-start
// @description  从GitHub自动加载最新版本
// @require      https://raw.githubusercontent.com/edica02/DianJingWang/master/%E6%AD%A3%E9%A3%8E%E7%BD%91%E6%A0%A1.js
// ==/UserScript==
```

3. 按 `Ctrl+S` 保存
4. Chrome浏览器：进入 chrome://extensions/ → 找到 Tampermonkey → 点击"详情" → 确认"允许用户脚本"权限
**方法二：手动安装**

复制 [正风网校.js](./正风网校.js) 的全部内容到 Tampermonkey 编辑器中。

## 🎮 使用

1. 登录 [正风网校](https://www.zfwx.com)
2. 进入 **我的中心** → **我要听课** (改版后的入口；需要提前选课[购买课程]）
3. 脚本会自动：
   - 展开所有课程
   - 找到第一个未完成的课程
   - 打开播放窗口
   - 设置倍速播放
   - 完成后自动关闭，刷新页面，找下一个

4. 右上角会显示控制面板，显示当前状态

## ⚙️ 配置

可在脚本中修改 `CONFIG` 对象：

```javascript
const CONFIG = {
    targetSpeed: 8.0,           // 默认倍速
    shortVideoDuration: 600,    // 短视频阈值（秒）
    shortVideoSpeed: 2.0,       // 短视频倍速
    heartbeatTimeout: 60000,    // 心跳超时（毫秒）
    // ...
};
```

## ⚠️ 免责声明

本工具仅供学习交流使用。使用本工具产生的任何后果由用户自行承担。

## 📝 更新日志

- **V17.0** - 按顶层课程总进度选课：总进度 100% 的套课整门跳过，不再因章节显示 99% 而重复听
- **V16.9** - 自动处理“欢迎回来听课”等站方 confirm 弹窗：自动点击“接着听”按钮
- **V16.8** - 修复 Aliplayer 末帧 `v.ended` 不置位导致漏判播放完成：用 currentTime 临近 duration 判定，看门狗兜底
- **V16.7** - 增加看门狗监控：视频无进度时自动尝试恢复，仍无进度则记断点刷新、从上次中断处继续
- **V16.6** - 修复与站方“下个视频将在 N 秒后播放”倒计时相撞导致卡在 4 秒的遮罩
- **V16.5** - 修复 4x/8x 倍速播完后不自动下一讲：结束后直接点击右侧目录的下一讲
- **V16.4** - 适配 2026 改版：hash 路由 SPA 自动进入听课页；兼容 Aliplayer 的 `video.play()` 无返回值
- **V16.0** - 默认2倍速，控制面板可手动切换2/4/8倍速
- **V15.2** - 短视频优化：时长<10分钟降为2倍速
- **V15.1** - 修复循环开关窗问题
- **V15.0** - 智能延迟 + 多窗口防护
- **V14.9** - 播放完毕后刷新页面获取最新进度
