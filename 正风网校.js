// ==UserScript==
// @name         正风网校-后台挂机终结版-V17.0 (Watchdog)
// @namespace    http://tampermonkey.net/
// @version      17.0
// @description  【V17.0】按顶层课程总进度选课：总进度100%的套课整门跳过，不再因章节99%重复听。
// @author       Assistant
// @match        *://*.zfwx.com/*
// @match        *://vv.zfwx.com/*
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    const CONFIG = {
        debug: true,
        autoReply: "老师我在，正在认真听课",
        tingkeScanInterval: 5000,
        playerScanInterval: 1000,
        heartbeatInterval: 10000,
        heartbeatTimeout: 60000,

        minDelayAfterRefresh: 3000,
        maxDelayAfterRefresh: 15000,

        defaultSpeed: 2.0,
        availableSpeeds: [2, 4, 8],

        shortVideoDuration: 600,
        shortVideoSpeed: 2.0,

        watchdogStallMs: 15000,
        watchdogRecoverCooldownMs: 30000
    };

    const LOCK_KEY = 'zfwx_player_open';
    const HEARTBEAT_KEY = 'zfwx_player_heartbeat';
    const PROGRESS_KEY = 'zfwx_player_progress';
    const NEED_REFRESH_KEY = 'zfwx_need_refresh';
    const SPEED_KEY = 'zfwx_user_speed';
    const PLAYER_INSTANCE_KEY = 'zfwx_player_instance';

    let currentSpeed = CONFIG.defaultSpeed;
    let pageFullyLoaded = false;
    let videoDurationChecked = false;
    let isShortVideo = false;
    let isLaunching = false;  // 本地锁：防止同一页面内重复触发
    let pendingLaunchTimer = null;  // 【V17.0】防止 setTimeout 回调堆积
    let myInstanceId = null;  // 【V17.0】Player 唯一实例 ID
    let endedHandled = false;  // 【V17.0】本讲结束只处理一次
    let wdLastTime = -1;  // 【V17.0】看门狗：上次看到的 currentTime
    let wdLastProgressAt = Date.now();  // 【V17.0】看门狗：上次看到进度的时刻
    let wdLastRecoverAt = 0;  // 【V17.0】看门狗：上次恢复尝试的时刻

    function log(msg, color = "#00bcd4") {
        if (!CONFIG.debug) return;
        console.log(`%c[正风V17.0]%c ${msg}`, `color:${color};font-weight:bold`, "");
        const el = document.getElementById('z-status-text');
        if (el) el.innerText = msg;
    }

    function getCurProgress(node) {
        try {
            const text = (node || document).innerText || "";
            const match = text.match(/(\d+)%/);
            if (match) return parseInt(match[1], 10);
        } catch (e) { }
        return -1;
    }

    // 【V17.0】以顶层课程（套课）的总进度为准：.courseDetail 第一段文字里的第一个百分比就是总进度。
    // 总进度 100% 的整门课即使某个章节因倍速显示 99%，也视为听完，整门跳过，不再回头重听。
    function isTopCourseComplete(node) {
        const block = node && node.closest ? node.closest('.courseDetail') : null;
        if (!block) return false;
        return getCurProgress(block) >= 100;
    }

    // --- 用户速度设置 ---
    function getUserSpeed() {
        const saved = localStorage.getItem(SPEED_KEY);
        return saved ? parseFloat(saved) : CONFIG.defaultSpeed;
    }

    function setUserSpeed(speed) {
        localStorage.setItem(SPEED_KEY, speed.toString());
        currentSpeed = speed;
        updateSpeedDisplay(speed);
        updateSpeedButtons(speed);
        const v = document.querySelector('video');
        if (v) {
            v.playbackRate = speed;
            log(`切换到 ${speed}x 倍速`, "#4CAF50");
        }
    }

    // --- 刷新信号机制 ---
    function setNeedRefresh() {
        localStorage.setItem(NEED_REFRESH_KEY, Date.now().toString());
    }

    function checkAndClearNeedRefresh() {
        const val = localStorage.getItem(NEED_REFRESH_KEY);
        if (val) {
            localStorage.removeItem(NEED_REFRESH_KEY);
            return true;
        }
        return false;
    }

    // --- 严格单窗口锁定机制 ---
    // 只有一个信号：LOCK_KEY + HEARTBEAT_KEY
    // - 设置锁 = 播放窗口正在运行
    // - tingke 打开播放前先设锁，再打开
    // - 每次循环先检查锁 + 本地 isLaunching 标记

    function isPlayerActive() {
        const locked = localStorage.getItem(LOCK_KEY) === 'true';
        if (!locked) return false;

        const lastHeartbeat = parseInt(localStorage.getItem(HEARTBEAT_KEY) || '0', 10);
        const now = Date.now();

        if (now - lastHeartbeat > CONFIG.heartbeatTimeout) {
            log("心跳超时 (>60秒)，解锁", "#4CAF50");
            clearPlayerLock();
            return false;
        }

        return true;
    }

    function setPlayerLock(progress) {
        localStorage.setItem(LOCK_KEY, 'true');
        localStorage.setItem(HEARTBEAT_KEY, Date.now().toString());
        if (progress !== undefined) {
            localStorage.setItem(PROGRESS_KEY, progress.toString());
        }
    }

    function updateHeartbeat() {
        // 【V17.0】心跳时同时检查自己的实例 ID 是否还是活跃的
        if (myInstanceId) {
            const currentInstance = localStorage.getItem(PLAYER_INSTANCE_KEY);
            if (currentInstance && currentInstance !== myInstanceId) {
                log("实例 ID 被覆盖，自身是多余窗口，关闭", "#f44336");
                window.close();
                return;
            }
        }
        localStorage.setItem(HEARTBEAT_KEY, Date.now().toString());
    }

    function clearPlayerLock() {
        localStorage.removeItem(LOCK_KEY);
        localStorage.removeItem(HEARTBEAT_KEY);
        localStorage.removeItem(PROGRESS_KEY);
        localStorage.removeItem(PLAYER_INSTANCE_KEY);
    }

    function getStoredProgress() {
        const p = localStorage.getItem(PROGRESS_KEY);
        return p ? parseInt(p, 10) : -1;
    }

    // --- 智能等待页面加载 ---
    function waitForPageReady() {
        return new Promise((resolve) => {
            const startTime = Date.now();

            function checkReady() {
                const elapsed = Date.now() - startTime;

                if (elapsed >= CONFIG.maxDelayAfterRefresh) {
                    log("等待超时，继续执行", "#FF9800");
                    resolve();
                    return;
                }

                const hasContent = document.querySelectorAll('span.player').length > 0 ||
                                   document.querySelectorAll('.videoList').length > 0;
                const isLoading = document.body.innerText.includes('加载中') ||
                                  document.querySelector('.loading');
                const minTimePassed = elapsed >= CONFIG.minDelayAfterRefresh;

                if (hasContent && !isLoading && minTimePassed) {
                    log(`页面加载完成 (${elapsed}ms)`, "#4CAF50");
                    resolve();
                    return;
                }

                setTimeout(checkReady, 500);
            }

            checkReady();
        });
    }

    // --- 核心黑科技 ---
    function spoofMultiple() {
        try {
            Object.defineProperty(unsafeWindow, 'multiple', {
                get: () => 2.0,
                set: () => { },
                configurable: true
            });
        } catch (e) { }
    }
    spoofMultiple();

    function hackVisibilityAPI() {
        try {
            Object.defineProperty(document, 'hidden', { value: false, configurable: true, writable: true });
            Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true, writable: true });
            const oldListen = EventTarget.prototype.addEventListener;
            EventTarget.prototype.addEventListener = function (type, listener, options) {
                if (['visibilitychange', 'blur'].includes(type)) return;
                return oldListen.call(this, type, listener, options);
            };
        } catch (e) { }
    }
    hackVisibilityAPI();

    function enableBackgroundAudio() {
        try {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (!AudioContext) return;
            const ctx = new AudioContext();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.frequency.value = 100;
            gain.gain.value = 0.0001;
            osc.start();
            setInterval(() => { if (ctx.state === 'suspended') ctx.resume(); }, 5000);
        } catch (e) { }
    }

    // --- UI 面板 ---
    function createPanel(mode) {
        if (document.getElementById('zfwx-v16-panel')) return;
        const div = document.createElement('div');
        div.id = 'zfwx-v16-panel';
        div.style.cssText = `position:fixed;top:60px;right:20px;width:280px;background:rgba(0,0,0,0.92);border:2px solid #FF5722;color:#fff;padding:12px;z-index:999999;border-radius:10px;font-size:12px;box-shadow:0 4px 20px rgba(0,0,0,0.5);`;

        const currentUserSpeed = getUserSpeed();

        div.innerHTML = `
            <div style="font-weight:bold;color:#FF5722;margin-bottom:8px;font-size:14px;">🚀 正风控制中心 V17.0</div>
            <div style="margin:4px 0;">模式: <span style="color:#FFEB3B">${mode}</span></div>
            <div style="margin:4px 0;">倍速: <span id="z-speed-text" style="color:#4CAF50">${currentUserSpeed}x</span></div>
            <div style="margin:8px 0;">
                <span style="margin-right:8px;">切换:</span>
                ${CONFIG.availableSpeeds.map(s => `
                    <button id="z-speed-btn-${s}" data-speed="${s}"
                        style="margin:2px;padding:4px 12px;border:none;border-radius:4px;cursor:pointer;
                               background:${s === currentUserSpeed ? '#FF5722' : '#444'};
                               color:${s === currentUserSpeed ? '#fff' : '#aaa'};">${s}x</button>
                `).join('')}
            </div>
            <div style="margin:4px 0;">状态: <span id="z-status-text" style="color:#8BC34A">初始化...</span></div>
            <div style="margin:4px 0;">监控: <span id="z-watchdog-text" style="color:#8BC34A">待机</span></div>
        `;
        document.body.appendChild(div);

        CONFIG.availableSpeeds.forEach(s => {
            const btn = document.getElementById(`z-speed-btn-${s}`);
            if (btn) {
                btn.addEventListener('click', () => setUserSpeed(s));
            }
        });
    }

    function updateSpeedDisplay(speed) {
        const el = document.getElementById('z-speed-text');
        if (el) el.innerText = `${speed}x`;
    }

    function updateSpeedButtons(activeSpeed) {
        CONFIG.availableSpeeds.forEach(s => {
            const btn = document.getElementById(`z-speed-btn-${s}`);
            if (btn) {
                btn.style.background = s === activeSpeed ? '#FF5722' : '#444';
                btn.style.color = s === activeSpeed ? '#fff' : '#aaa';
            }
        });
    }

    // ============================================================
    // ==================== TINGKE 页面逻辑 ====================
    // ============================================================
    async function runTingkeMode() {
        createPanel('TINGKE');
        log("控制中心启动 (严格单窗口)", "#FF5722");

        await waitForPageReady();
        pageFullyLoaded = true;

        tingkeLoop();
        setInterval(tingkeLoop, CONFIG.tingkeScanInterval);

        window.addEventListener('storage', (e) => {
            if (e.key === NEED_REFRESH_KEY && e.newValue) {
                log("收到刷新信号，3秒后刷新...", "#FF5722");
                setTimeout(() => location.reload(), 3000);
            }
        });
    }

    function tingkeLoop() {
        if (!pageFullyLoaded) {
            log("等待页面加载...", "#FF9800");
            return;
        }

        // 【关键】本地锁：已经在打开窗口的过程中，跳过
        if (isLaunching) {
            log("正在打开窗口，跳过...", "#FF9800");
            return;
        }

        if (checkAndClearNeedRefresh()) {
            log("检测到刷新信号，3秒后刷新...", "#FF5722");
            setTimeout(() => location.reload(), 3000);
            return;
        }

        // 检查是否有活跃的播放窗口
        if (isPlayerActive()) {
            const lastHB = parseInt(localStorage.getItem(HEARTBEAT_KEY) || '0', 10);
            const ago = Math.round((Date.now() - lastHB) / 1000);
            const storedProgress = getStoredProgress();
            const speed = getUserSpeed();
            updateSpeedDisplay(speed);
            log(`播放中 (${storedProgress}%, ${speed}x, ${ago}秒前心跳)`, "#FF9800");
            return;
        }

        // 检查心跳超时（isPlayerActive 已处理，此时状态为 idle）
        // 如果锁刚被清除，刷新页面获取最新进度
        const lockJustCleared = !localStorage.getItem(LOCK_KEY) && 
                                 localStorage.getItem('zfwx_was_playing') === 'true';
        if (lockJustCleared) {
            localStorage.removeItem('zfwx_was_playing');
            log("播放刚结束，刷新获取最新进度...", "#FF5722");
            setTimeout(() => location.reload(), 1000);
            return;
        }

        // 空闲，找下一个
        updateSpeedDisplay(getUserSpeed());
        expandAllCourses();

        // 【V17.0】用 pendingLaunchTimer 防止多个 setTimeout 回调堆积
        if (!pendingLaunchTimer) {
            pendingLaunchTimer = setTimeout(() => {
                pendingLaunchTimer = null;
                if (!isLaunching && !isPlayerActive()) {
                    clickFirstIncompleteLecture();
                }
            }, 2000);
        }
    }

    function expandAllCourses() {
        const courseHeaders = document.querySelectorAll('span.classTitle.isCourse');

        let expanded = 0;
        courseHeaders.forEach(header => {
            const container = header.closest('.courseDetail') || header.parentElement;
            const videoLists = container ? container.querySelectorAll('.videoList') : [];

            if (videoLists.length === 0) {
                header.click();
                expanded++;
            }
        });

        if (expanded > 0) {
            log(`展开了 ${expanded} 个课程`, "#FF9800");
        }
    }

    function clickFirstIncompleteLecture() {
        // 三重检查：本地锁 + localStorage 锁 + 是否活跃
        if (isLaunching || isPlayerActive()) {
            return;
        }

        const playBtns = document.querySelectorAll('span.player');

        for (let btn of playBtns) {
            if (!btn.offsetParent) continue;

            const row = btn.closest('.videoList') || btn.parentElement?.parentElement;
            if (!row) continue;

            if (isTopCourseComplete(row)) continue;
            const progress = getCurProgress(row);

            if (progress !== -1 && progress < 100) {
                const speed = getUserSpeed();
                log(`发现 ${progress}% 课程，${speed}x 倍速`, "#4CAF50");

                // 1. 先设本地锁（立即生效，防止同一 JS 线程内重复进入）
                isLaunching = true;
                // 2. 再设 localStorage 锁（跨标签页生效）
                setPlayerLock(progress);
                // 3. 标记正在播放（用于刷新检测）
                localStorage.setItem('zfwx_was_playing', 'true');

                const link = btn.closest('a') || btn.querySelector('a') || btn;
                const href = link.href || link.getAttribute('data-url');

                if (href) {
                    window.open(href, '_blank');
                } else {
                    btn.click();
                }

                setTimeout(() => window.focus(), 100);
                return;
            }
        }

        const altPlayBtns = Array.from(document.querySelectorAll('a, span')).filter(el =>
            el.innerText.trim() === '播放' && el.offsetParent
        );

        for (let btn of altPlayBtns) {
            const row = btn.closest('tr') || btn.closest('.videoList') || btn.parentElement?.parentElement;
            if (!row) continue;

            if (isTopCourseComplete(row)) continue;
            const progress = getCurProgress(row);
            if (progress !== -1 && progress < 100) {
                const speed = getUserSpeed();
                log(`(备用) ${progress}% 课程，${speed}x`, "#4CAF50");

                isLaunching = true;
                setPlayerLock(progress);
                localStorage.setItem('zfwx_was_playing', 'true');

                const href = btn.href || btn.getAttribute('data-url');
                if (href) {
                    window.open(href, '_blank');
                } else {
                    btn.click();
                }
                setTimeout(() => window.focus(), 100);
                return;
            }
        }

        log("暂无未完课程，等待中...", "#9E9E9E");
    }

    // ============================================================
    // ==================== PLAYER 页面逻辑 ====================
    // ============================================================
    function runPlayerMode() {
        createPanel('PLAYER');

        // 【V17.0】生成唯一实例 ID 并写入 localStorage
        myInstanceId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        const existingInstance = localStorage.getItem(PLAYER_INSTANCE_KEY);

        // 如果已有活跃的 Player 且心跳未超时，自己是多余的
        if (existingInstance && isPlayerActive()) {
            log("检测到另一个活跃的播放窗口，关闭自身", "#f44336");
            setTimeout(() => window.close(), 1000);
            return;
        }

        // 抢占：写入自己的实例 ID
        localStorage.setItem(PLAYER_INSTANCE_KEY, myInstanceId);

        const storedProgress = getStoredProgress();
        currentSpeed = getUserSpeed();

        log(`播放启动 [${myInstanceId}] (${storedProgress}%, ${currentSpeed}x)`, "#E91E63");
        updateSpeedDisplay(currentSpeed);

        document.body.addEventListener('click', enableBackgroundAudio, { once: true });

        // 确保锁定
        setPlayerLock(storedProgress);

        // 心跳（含实例 ID 自检）
        setInterval(() => {
            updateHeartbeat();
        }, CONFIG.heartbeatInterval);

        // 关闭前清除
        window.addEventListener('beforeunload', () => {
            // 只有当自己仍是活跃实例时才清锁
            const currentInstance = localStorage.getItem(PLAYER_INSTANCE_KEY);
            if (!currentInstance || currentInstance === myInstanceId) {
                clearPlayerLock();
                setNeedRefresh();
            }
        });

        // 【V17.0】延迟 3 秒后再次确认自己是唯一实例
        setTimeout(() => {
            const currentInstance = localStorage.getItem(PLAYER_INSTANCE_KEY);
            if (currentInstance !== myInstanceId) {
                log("实例 ID 被覆盖，关闭多余窗口", "#f44336");
                window.close();
                return;
            }
            log("实例唯一性确认通过 ✓", "#4CAF50");
        }, 3000);

        setInterval(() => {
            handlePopups();
            manageVideo();
            spoofMultiple();
        }, CONFIG.playerScanInterval);
    }

    // 【V17.0】播放结束后，直接点击目录里的下一讲。
    // 改版站点用 multiple 变量累计 sysNewTime；脚本把 multiple 固定为 2.0 以绕过“multiple<=2 才记学时”，
    // 但实际 video.playbackRate 是 4x/8x 时 sysNewTime 只按 2 倍速累加。播放到末尾时
    // sysNewTime+240 < nowPlayTime，站方的 ended 自动下一讲不触发；回到列表又因为进度没满 100%
    // 重新选回同一讲，表现为“不能自动播放下一讲”。
    // 因此结束后直接从右侧目录（.play_playerML li.on 的下一项）点击下一讲。
    function tryAutoPlayNextLecture() {
        const items = document.querySelectorAll('.play_playerML li');
        let currentIndex = -1;
        for (let i = 0; i < items.length; i++) {
            if (items[i].classList.contains('on')) { currentIndex = i; break; }
        }
        if (currentIndex < 0 || currentIndex + 1 >= items.length) return false;
        const nextItem = items[currentIndex + 1];
        if (nextItem.getAttribute('data-status') !== 'bofang') return false;
        const nextBtn = nextItem.querySelector('.cw');
        if (!nextBtn) return false;
        log(`▶ 自动播放下一讲：${(nextBtn.innerText || '').trim().slice(0, 30)}`, "#4CAF50");
        endedHandled = true;
        videoDurationChecked = false;
        isShortVideo = false;
        currentSpeed = getUserSpeed();
        nextBtn.click();
        return true;
    }

    // 【V17.0】Aliplayer 播放到最后一帧时 currentTime 停在 duration 前约 1 秒，v.ended 一直是 false。
    // 只看 v.ended 会漏判“已放完”，所以用 currentTime 距 duration 2 秒以内也算完成。
    function isVideoFinished(v) {
        if (v.ended) return true;
        const d = v.duration;
        return !!(d && isFinite(d) && d > 0 && v.currentTime >= d - 2);
    }

    // 【V17.0】看门狗监控：随时看视频是否在跑（currentTime 是否持续前进）。
    // 连续 watchdogStallMs 没有前进 → 先尝试 v.play()；5 秒后还不前进 → 记录断点并 reload 本页，
    // 重载后站内按已记录的学习进度（hadTime）从上次中断的地方继续。
    function watchdogTick(v) {
        const now = Date.now();
        if (isVideoFinished(v)) { wdLastTime = v.currentTime; wdLastProgressAt = now; return; }
        if (!isFinite(v.currentTime)) return;

        // 正常前进（或同页切换到了下一讲，currentTime 回到 0）
        if (v.currentTime > wdLastTime + 0.05 || v.currentTime < wdLastTime - 1) {
            wdLastTime = v.currentTime;
            wdLastProgressAt = now;
            const wdEl = document.getElementById('z-watchdog-text');
            if (wdEl) wdEl.innerText = `运行中 ${Math.floor(v.currentTime)}s / ${Math.floor(v.duration || 0)}s`;
            return;
        }

        const stalled = now - wdLastProgressAt;
        if (stalled < CONFIG.watchdogStallMs) return;
        if (now - wdLastRecoverAt < CONFIG.watchdogRecoverCooldownMs) return;

        wdLastRecoverAt = now;
        wdLastProgressAt = now;
        log(`🛡 监控：已 ${Math.round(stalled / 1000)} 秒无进度，尝试恢复`, "#FF9800");
        const wdEl = document.getElementById('z-watchdog-text');
        if (wdEl) wdEl.innerText = `无进度 ${Math.round(stalled / 1000)}s，尝试恢复`;

        // 1) 先补一次 play()
        try {
            const playPromise = v.play();
            if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => { });
        } catch (e) { }

        // 2) 5 秒后还没动 → 记下断点并刷新页面，站内按已记录进度从前次中断处继续
        const beforeTime = v.currentTime;
        setTimeout(() => {
            const vv = document.querySelector('video');
            if (!vv || isVideoFinished(vv)) return;
            if (vv.currentTime > beforeTime + 0.1) return;
            try { sessionStorage.setItem('zfwx_watchdog_resume', String(vv.currentTime)); } catch (e) { }
            log(`🛡 监控：仍无进度，刷新页面从 ${Math.floor(vv.currentTime)} 秒处继续`, "#FF9800");
            location.reload();
        }, 5000);
    }

    function manageVideo() {
        const v = document.querySelector('video');
        if (!v) return;

        watchdogTick(v);

        // 【V17.0】站方“下个视频将在 N 秒后播放”的倒计时出现时，直接点它的“立即播放”，
        // 让站方自己的 autoPlayNextFunc 去 clearInterval(countDown) 并隐藏 .blackbj 遮罩。
        // 不能同时再点目录的 .cw：player.on('play') 会清掉倒计时，但不会隐藏 .blackbj，
        // 就会卡在“下个视频将在 4 秒后播放”。
        const autoNextMask = document.querySelector('.blackbj');
        const autoNextBtn = document.querySelector('.djsBotBtn .startPlay');
        if (autoNextMask && autoNextBtn && getComputedStyle(autoNextMask).display !== 'none') {
            log("▶ 自动播放下一讲（立即播放）", "#4CAF50");
            endedHandled = true;
            videoDurationChecked = false;
            isShortVideo = false;
            currentSpeed = getUserSpeed();
            autoNextBtn.click();
            return;
        }

        if (!isVideoFinished(v)) endedHandled = false;

        if (!videoDurationChecked && v.duration && !isNaN(v.duration)) {
            videoDurationChecked = true;
            if (v.duration < CONFIG.shortVideoDuration) {
                isShortVideo = true;
                if (currentSpeed > CONFIG.shortVideoSpeed) {
                    currentSpeed = CONFIG.shortVideoSpeed;
                    log(`短视频 (${Math.round(v.duration/60)}分钟)，降为 ${currentSpeed}x`, "#FF9800");
                }
            } else {
                log(`视频时长 ${Math.round(v.duration/60)} 分钟`, "#9E9E9E");
            }
        }

        const targetSpeed = isShortVideo ? Math.min(currentSpeed, CONFIG.shortVideoSpeed) : getUserSpeed();

        if (v.playbackRate !== targetSpeed) {
            v.playbackRate = targetSpeed;
            v.muted = true;
            currentSpeed = targetSpeed;
            log(`设置 ${targetSpeed}x 倍速${isShortVideo ? ' (短视频)' : ''}`, "#E91E63");
            updateSpeedDisplay(targetSpeed);
        }

        if (typeof unsafeWindow.multiple !== 'undefined') {
            unsafeWindow.multiple = 2.0;
        }

        if (v.paused && !isVideoFinished(v) && v.readyState > 2) {
            // 【V17.0】改版后的 Aliplayer 会重写 video.play()，其返回 undefined 而非 Promise；
            //            直接 .catch() 会每秒抛 TypeError。这里做兼容处理。
            try {
                const playPromise = v.play();
                if (playPromise && typeof playPromise.catch === 'function') {
                    playPromise.catch(() => { });
                }
            } catch (e) { }
        }

        if (isVideoFinished(v)) {
            if (endedHandled) return;
            if (tryAutoPlayNextLecture()) return;
            endedHandled = true;
            log("🎉 播放结束，关闭窗口...", "#4CAF50");
            setTimeout(() => {
                clearPlayerLock();
                setNeedRefresh();
                window.close();
            }, 2000);
        }
    }

    function handlePopups() {
        // 【V17.0】站方自定义 confirm 弹窗（.conDt）：“欢迎回来听课”/“温馨提示”，
        // 有“接着听”按钮就点它（不要点“重新听”）。
        const confirmDlg = Array.from(document.querySelectorAll('.conDt')).find(el => getComputedStyle(el).display !== 'none');
        if (confirmDlg) {
            const confirmBtns = Array.from(confirmDlg.querySelectorAll('.test_SubBtnbox a'));
            const continueBtn = confirmBtns.find(b => /接着听|继续听|继续学习/.test((b.innerText || '').trim()));
            if (continueBtn) {
                log("处理「欢迎回来听课」弹窗：点击「接着听」", "#FF9800");
                continueBtn.click();
                return;
            }
        }

        const resume = document.querySelector('.play_sureBtn');
        if (resume && resume.offsetParent) {
            resume.click();
            log("关闭'继续学习'弹窗", "#FF9800");
        }

        const reply = document.querySelector('.timeoutTip a, .pop-up-box-btn2');
        if (reply && reply.offsetParent && reply.innerText.includes('回复')) {
            reply.click();
            setTimeout(() => {
                const area = document.querySelector('.play_chatTxt textarea');
                const btn = document.querySelector('.play_chatTxt a');
                if (area && btn) {
                    area.value = CONFIG.autoReply;
                    area.dispatchEvent(new Event('input', { bubbles: true }));
                    btn.click();
                    log("自动回复查岗", "#FF9800");
                }
            }, 500);
        }

        const cont = document.querySelector('.test_ContinueBtn');
        if (cont && cont.offsetParent) cont.click();

        const layerBtn = document.querySelector('.layui-layer-btn0, .layui-layer-btn a');
        if (layerBtn && layerBtn.offsetParent) {
            const txt = document.body.innerText;
            if (txt.includes('重复') || txt.includes('多窗口') || txt.includes('不计入')) {
                layerBtn.click();
                log("检测到多窗口警告，关闭自身", "#f44336");
                // 【V17.0】发现多窗口警告 → 说明自己是多余的，关闭
                clearPlayerLock();
                setNeedRefresh();
                setTimeout(() => window.close(), 1000);
                return;
            }
        }

        const bodyText = document.body.innerText;
        if (bodyText.includes('已经听完') || (bodyText.includes('听完') && (bodyText.includes('重新听') || bodyText.includes('继续听')))) {
            log("课程已完成，关闭窗口...", "#4CAF50");
            clearPlayerLock();
            setNeedRefresh();
            window.close();
            return;
        }
    }

    // ============================================================
    // ==================== 启动入口 ====================
    // ============================================================
    function bootForLocation() {
        const url = location.href;

        if (url.includes('/tingke')) {
            runTingkeMode();
        } else if (url.includes('/wxqt/package/course')) {
            runPlayerMode();
        }
    }

    window.addEventListener('load', bootForLocation);

    // 【V17.0】2026改版：我的中心改成 hash 路由 SPA——点“我要听课”只把地址改成 #/tingke，
    // 不会重新触发 load，document-start 的脚本也就不会再次执行。
    // 监听 hashchange：进入听课页/播放页时主动 reload，让脚本以正确 URL 重新启动。
    window.addEventListener('hashchange', () => {
        const url = location.href;
        if (url.includes('/tingke') || url.includes('/wxqt/package/course')) {
            location.reload();
        }
    });

})();
