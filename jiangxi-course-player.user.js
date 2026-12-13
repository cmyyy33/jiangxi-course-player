// ==UserScript==
// @name         江西智慧教育 · 课程连播
// @namespace    urn:jx-course-player
// @version      1.2.0
// @description  支持江西全员培训教师学习平台和江西智慧教育平台，连播时自动处理随堂打卡，播完后打开下一节。
// @match        https://www.ttcdw.cn/p/course/videorevision/*
// @match        https://smartjxedu.cn/*
// @match        https://*.smartjxedu.cn/*
// @match        https://*.jx.smartedu.cn/*
// @match        https://jx.smartedu.cn/*
// @match        https://basic.jxeduyun.com/*
// @grant        none
// @noframes
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  if (window !== window.top || document.querySelector('#jx-course-player')) return;

  const useCatalog = location.hostname === 'www.ttcdw.cn' && location.pathname.startsWith('/p/course/videorevision/');
  const host = document.createElement('aside');
  host.id = 'jx-course-player';
  host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483646;';
  const ui = host.attachShadow({ mode: 'open' });
  ui.innerHTML = `
    <style>
      * { box-sizing: border-box; }
      section { width: min(284px, calc(100vw - 32px)); background: #fff; color: #193a40;
        font: 14px/1.55 "Microsoft YaHei", sans-serif; padding: 15px 16px;
        border: 1px solid #b8cfcf; border-radius: 12px; box-shadow: 0 4px 18px #18373824; }
      header { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
      strong { font-size: 16px; }
      button { font: inherit; cursor: pointer; }
      header button { border: 0; background: transparent; color: #36636b; }
      p { margin: 12px 0; }
      progress { display: block; width: 100%; height: 6px; accent-color: #14756b; }
      small { display: block; margin: 5px 0 12px; color: #52686c; font-variant-numeric: tabular-nums; }
      #action { border: 0; border-radius: 6px; background: #14665e; color: #fff; padding: 7px 14px; }
      #action:disabled { background: #e5eceb; color: #536664; cursor: default; }
      [hidden] { display: none; }
      section.compact { width: auto; padding: 7px 12px; }
    </style>
    <section aria-label="课程连播助手">
      <header><strong>课程连播</strong><button id="fold" aria-expanded="true">收起</button></header>
      <div id="details">
        <p id="status" role="status"></p>
        <progress id="bar" max="1" value="0" aria-label="本节视频进度"></progress>
        <small id="clock"></small>
        <button id="action">开始连播</button>
      </div>
    </section>`;
  document.body.append(host);
  const el = id => ui.getElementById(id);
  const carryKey = 'jx-course-player:next';
  let running = false;
  let video = null;
  let listeners = null;
  let attempted = false;
  let nextTimer = 0;
  let waitingSince = 0;
  let message = '';
  let hasForeignFrame = false;
  let multiple = false;
  let didFold = false;

  // 只在点击下一节后的短时间内，将连播传给同一标签页的新页面。
  try {
    const expires = Number(sessionStorage.getItem(carryKey));
    sessionStorage.removeItem(carryKey);
    running = Date.now() < expires;
  } catch { /* 浏览器禁用存储时，仍支持单页连播。 */ }

  function clearCarry() {
    try { sessionStorage.removeItem(carryKey); } catch { /* 存储不可用。 */ }
  }

  function visible(node) {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      node.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false;
  }

  function documents() {
    const docs = [document];
    hasForeignFrame = false;
    for (const doc of docs) {
      for (const frame of doc.querySelectorAll('iframe')) {
        if (!visible(frame)) continue;
        try {
          const child = frame.contentDocument;
          if (child && !docs.includes(child)) docs.push(child);
          if (!child) hasForeignFrame = true;
        } catch { hasForeignFrame = true; }
      }
    }
    return docs;
  }

  // 只处理随堂打卡窗口。以弹窗正文为锚点，避免点到目录或其他页面的“继续学习”。
  let checkIn = null;
  const compactText = text => (text || '').replace(/\s+/g, '');
  function checkInDialog(docs) {
    const hits = new Map();
    const selectors = 'button,a,[role="button"],[onclick],input[type="button"],input[type="submit"],div,span,p,li';
    for (const doc of docs) {
      if (!doc.body || !/打\s*卡/.test(doc.body.textContent)) continue;
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (!/打\s*卡/.test(text.data)) continue;
        const anchor = text.parentElement;
        if (anchor.closest('script,style,template,[inert],[aria-hidden="true"]') || !visible(anchor)) continue;
        for (let box = anchor; box && box !== doc.documentElement; box = box.parentElement) {
          if (box.querySelector('video,iframe,#jx-course-player')) break;
          const body = compactText(box.innerText);
          if (body.length > 350) break;
          const success = body.includes('打卡成功');
          if (success ? !body.includes('随堂打卡') && !checkIn :
              !body.includes('请进行课程打卡') && !body.includes('随堂打卡')) continue;
          const label = success ? '继续学习' : '确定打卡';
          const matches = [...box.querySelectorAll(selectors)].filter(node =>
            compactText(node.tagName === 'INPUT' ? node.value : node.innerText) === label && visible(node));
          // 按钮里可能还包着文字节点、图标或多层 span。只点击一次，让事件自然冒泡。
          for (const node of matches) {
            if (matches.some(child => child !== node && node.contains(child))) continue;
            const action = node.closest('button,a,[role="button"],[onclick]') || node;
            if (!box.contains(action) || action.closest('[target="_blank"],[aria-hidden="true"]')) continue;
            hits.set(action, { action, success });
          }
          if (matches.length || box.matches('dialog,[role="dialog"],[aria-modal="true"]')) break;
        }
      }
    }
    if (hits.size > 1) return { blocked: true };
    const hit = hits.values().next().value;
    if (hit) hit.blocked = !!hit.action.closest(':disabled,[disabled],[aria-disabled="true"],[inert],.disabled,.is-disabled') ||
      getComputedStyle(hit.action).pointerEvents === 'none';
    return hit;
  }

  function handleCheckIn(docs) {
    if (!running || waitingSince || multiple) return;
    const hit = checkInDialog(docs);
    const now = Date.now();
    if (hit) {
      if (!checkIn) checkIn = { stage: 'ready', since: now };
      if (hit.blocked) {
        checkIn.status = '请检查随堂打卡窗口，按钮不可用或有多个匹配项。';
        return;
      }
      // 提交后等待平台显示成功，按钮重绘也不重复提交。
      if (checkIn.stage === 'continue' || (!hit.success && checkIn.stage === 'sent')) {
        if (now - checkIn.since > 12000) checkIn.status = '打卡窗口仍在，请手动查看并处理。';
        return;
      }
      checkIn.stage = hit.success ? 'continue' : 'sent';
      checkIn.since = now;
      checkIn.status = hit.success ? '打卡成功，正在继续学习…' : '已点击确定打卡，正在等待平台确认…';
      hit.action.click();
      return;
    }
    if (!checkIn) return;
    // 等待平台切换弹窗。只有确认成功并且弹窗关闭后，才补一次播放。
    if (checkIn.stage !== 'continue' && now - checkIn.since < 12000) return;
    const resume = checkIn.stage === 'continue';
    checkIn = null;
    if (video?.ended) return ended();
    if (resume && video?.paused) {
      attempted = false;
      startVideo();
    }
  }

  function nextButton(docList) {
    const labels = /^(下一节(课)?|下一小节|下一课(时)?|下一讲|下一(个|段)?视频|下一课件)$/;
    const controls = [];
    for (const doc of docList) {
      for (const node of doc.querySelectorAll('button,a,[role="button"],input[type="button"],[onclick],[title],[aria-label]')) {
        if (!visible(node) || node.closest(':disabled,[aria-disabled="true"],[inert]')) continue;
        const names = [node.innerText, node.title, node.getAttribute('aria-label'), node.value];
        if (!names.some(name => labels.test(String(name || '').replace(/\s+/g, '').replace(/[>›»→]+$/, '')))) continue;
        const action = node.closest('button,a,[role="button"],[onclick]') || node;
        if (action.closest('[target="_blank"]') || controls.includes(action)) continue;
        controls.push(action);
      }
    }
    return controls.length === 1 ? controls[0] : null;
  }

  // 录屏中的目录行同时包含小节编号、时长和百分比，标题与进度可能分居不同子节点。
  function catalogTab() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (text.data.trim() === '课程目录' && visible(text.parentElement)) return text.parentElement;
    }
    return null;
  }

  function catalogRows(tab) {
    const rows = new Map();
    const time = /\d{1,2}:[0-5]\d:[0-5]\d/;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!time.test(text.data) || text.parentElement.closest('script,style,template')) continue;
      for (let row = text.parentElement; row && row !== document.body; row = row.parentElement) {
        if (row.contains(tab) || row.querySelector('video,iframe')) break;
        const label = row.innerText || '';
        const fields = label.split(time);
        if (fields.length !== 2) break;
        const title = fields[0].trim();
        const number = title.match(/(?:^|[^\d.])(\d+\.\d+(?:\.\d+)*)/);
        if (!number || !/\d\s*%/.test(label) || !visible(row)) continue;
        rows.set(row, number[1]);
        break;
      }
    }
    return [...rows].map(([node, number]) => ({ node, number }));
  }

  function selectedRow({ node }) {
    if (node.matches('[aria-current="true"],[aria-selected="true"],[aria-current="step"]') ||
        /(?:^|[\s_-])(active|selected|current|playing)(?:$|[\s_-])/i.test(node.className)) return true;
    // 该页面在当前小节整行使用蓝色背景，未选中行使用白色背景。
    const rgb = getComputedStyle(node).backgroundColor.match(/\d+/g);
    if (!rgb) return false;
    const [red, green, blue] = rgb.map(Number);
    return blue > 150 && blue - red > 65 && blue - green > 40;
  }

  function catalogNext(rows) {
    const selected = rows.filter(selectedRow);
    if (selected.length !== 1) {
      stop('无法确定当前小节，请展开课程目录并选择要播放的小节。');
      return null;
    }
    const current = selected[0];
    const next = rows[rows.indexOf(current) + 1];
    if (!next) {
      stop('已播完目录中最后一个可见小节，请查看课程目录。');
      return null;
    }
    const parts = current.number.split('.').map(Number);
    parts[parts.length - 1]++;
    if (parts.join('.') !== next.number ||
        next.node.closest(':disabled,[aria-disabled="true"],[inert],.disabled,[target="_blank"]')) {
      stop('下一小节不可用或编号不连续，请在目录中选择。');
      return null;
    }
    return next.node;
  }

  function stop(reason) {
    running = false;
    checkIn = null;
    attempted = false;
    waitingSince = 0;
    clearTimeout(nextTimer);
    clearCarry();
    message = reason;
    render();
  }

  function startVideo() {
    const target = video;
    if (!running || checkIn || !target || target.ended || attempted) return;
    attempted = true;
    target.play().catch(err => {
      if (target !== video || !running || err.name === 'AbortError') return;
      stop(err.name === 'NotAllowedError' ? '浏览器需要一次点击，请点“开始连播”。' : '视频暂时无法播放，请检查播放器后重试。');
    });
  }

  function ended() {
    if (!running || !video?.ended) return;
    const completed = video;
    const source = completed.currentSrc;
    const page = location.href;
    clearTimeout(nextTimer);
    // 先给播放器留出自行切节的时间。用户在 AI 标签页时，播完再展开目录。
    function advance(reopened = false) {
      if (!running || checkIn || completed !== video || !visible(completed) || !completed.ended ||
          completed.currentSrc !== source || location.href !== page) return;
      let next;
      if (useCatalog) {
        const tab = catalogTab();
        if (!tab) return stop('未找到“课程目录”，请在课程页手动选择下一小节。');
        const rows = catalogRows(tab);
        if (!reopened && !rows.length) {
          tab.click();
          nextTimer = setTimeout(() => advance(true), 900);
          return;
        }
        next = catalogNext(rows);
        if (!next) return;
      } else {
        next = nextButton(documents());
        if (!next) return stop('本节已播完。未找到唯一可用的“下一节”，请查看课程目录。');
      }
      try { sessionStorage.setItem(carryKey, String(Date.now() + 20000)); } catch { /* 可继续单页切换。 */ }
      waitingSince = Date.now();
      next.click();
      render();
    }
    nextTimer = setTimeout(advance, 1200);
  }

  function bind(target) {
    clearTimeout(nextTimer);
    listeners?.abort();
    video = target;
    attempted = false;
    if (!target) return;
    waitingSince = 0;
    clearCarry();
    listeners = new AbortController();
    const on = (name, fn) => target.addEventListener(name, fn, { signal: listeners.signal });
    on('ended', ended);
    on('loadedmetadata', () => {
      clearTimeout(nextTimer);
      waitingSince = 0;
      clearCarry();
      attempted = false;
      startVideo();
      render();
    });
    on('playing', () => { waitingSince = 0; clearCarry(); message = ''; render(); });
    on('pause', render);
    on('error', () => { if (running) stop('视频加载失败，请检查课程播放器后重试。'); });
    startVideo();
  }

  function formatTime(seconds) {
    const total = Math.floor(seconds);
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  }

  function fold(compact) {
    ui.querySelector('section').classList.toggle('compact', compact);
    el('details').hidden = compact;
    el('fold').textContent = compact ? '展开' : '收起';
    el('fold').setAttribute('aria-expanded', String(!compact));
  }

  function render() {
    let status = message;
    if (checkIn) status = checkIn.status;
    else if (waitingSince) status = '正在等待下一节视频…';
    else if (multiple) status = '检测到多个视频，请先播放要学习的那一个。';
    else if (!video && !status) status = hasForeignFrame ? '未识别到视频。播放器可能位于外部嵌入页。' : '请打开一节包含视频的课程。';
    else if (video && !status) {
      if (!running) status = '已识别课程视频，可以开始连播。';
      else if (video.ended) status = '本节已播完，正在检查下一节。';
      else if (video.paused) status = '视频已暂停，可在播放器中继续。';
      else status = useCatalog ? '正在播放，播完后按右侧课程目录连播。' : '正在播放，播完后自动进入下一节。';
    }
    if (el('status').textContent !== status) el('status').textContent = status;
    const duration = video?.duration;
    const timed = Number.isFinite(duration) && duration > 0;
    el('bar').hidden = !timed;
    el('clock').hidden = !timed;
    if (timed) {
      el('bar').value = video.currentTime / duration;
      el('clock').textContent = formatTime(video.currentTime) + ' / ' + formatTime(duration);
    }
    el('action').disabled = !running && (!video || video.ended);
    el('action').textContent = running ? '停止连播' : '开始连播';
  }

  function scan() {
    const docs = documents();
    const videos = docs.flatMap(doc => [...doc.querySelectorAll('video')].filter(visible));
    const playing = videos.filter(item => !item.paused && !item.ended);
    const target = videos.length === 1 ? videos[0] : playing.length === 1 ? playing[0] :
      (running && videos.includes(video) && !playing.length ? video : null);
    multiple = videos.length > 1 && !target;
    handleCheckIn(docs);
    if (target !== video) {
      message = '';
      bind(target);
    }
    if (waitingSince && Date.now() - waitingSince > 15000) stop('已点下一节，尚未检测到新视频，请查看课程页面。');
    if (!didFold) fold(!video && !running);
    render();
  }

  el('fold').onclick = () => { didFold = true; fold(!el('details').hidden); };
  el('action').onclick = () => {
    if (running) {
      video?.pause();
      stop('连播已停止。');
    } else if (video && !video.ended) {
      message = '';
      running = true;
      attempted = false;
      handleCheckIn(documents());
      startVideo();
      render();
    }
  };
  scan();
  window.setInterval(scan, 1000);
})();
