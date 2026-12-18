/* 印刷审批单录入 — 纯前端单页应用
 * 数据存在本机浏览器 localStorage；识别时由浏览器直接调用视觉大模型 API。
 */
(function () {
  'use strict';

  // ======================= 常量 =======================
  var FIELDS = ['日期', '编号', '部门名称', '材料名称', '页数', '份数', '纸张规格', '备注'];
  var REQUIRED = ['日期', '部门名称', '材料名称', '页数', '份数', '纸张规格'];
  var FIELD_HINTS = {
    '日期': '如 2026-10-14', '编号': '红字编号，没有可空', '部门名称': '如 文理高一',
    '材料名称': '如 英语单词', '页数': '小写数字', '份数': '小写数字',
    '纸张规格': 'A4 / B4', '备注': '单面 / 双面 / 复印'
  };
  var LS_RECORDS = 'pysop_print_records_v1';
  var LS_SETTINGS = 'pysop_print_settings_v1';

  var PROVIDERS = {
    siliconflow: {
      label: '硅基流动（SiliconFlow）',
      url: 'https://api.siliconflow.cn/v1/chat/completions',
      model: 'Qwen/Qwen3-VL-30B-A3B-Instruct'
    },
    dashscope: {
      label: '阿里云百炼（通义千问 VL）',
      url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
      model: 'qwen3-vl-plus'
    },
    ark: {
      label: '火山方舟（豆包视觉）',
      url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
      model: 'doubao-1-5-vision-pro-32k-250115'
    },
    custom: { label: '自定义（OpenAI 兼容接口）', url: '', model: '' },
    mock: { label: '演示模式（不调接口）', url: '', model: '' }
  };

  var PROVIDER_NOTE = {
    siliconflow: '默认模型 Qwen/Qwen3-VL-30B-A3B-Instruct。cloud.siliconflow.cn 手机号注册，新用户送 14 元赠金（约可用几千张），左侧「API 密钥」新建后复制即可，不用实名和充值。',
    dashscope: '默认模型 qwen3-vl-plus（也可改成 qwen-vl-ocr）。API Key 在阿里云百炼控制台「API-KEY」里创建；需先在百炼「免费额度」里领取该模型额度，约 0.3~0.5 分钱/张。',
    ark: '默认模型 doubao-1-5-vision-pro-32k-250115。API Key 在火山方舟控制台创建；也可以把「推理接入点 ID」（ep-开头）填到模型里。',
    custom: '填 OpenAI 兼容的 /chat/completions 地址和模型名。',
    mock: '演示模式：不调用任何接口，用内置的 6 张样例结果走一遍完整流程，适合先体验。'
  };

  var PROMPT = [
    '你是一个学校《印刷审批单》的录入助手。图片是一张手写《印刷审批单》的照片，可能拍歪或横着，请先按文字方向把图片转正再识别。',
    '请提取下列字段，只输出一个 JSON 对象（不要 markdown 代码块，不要任何解释）：',
    '{',
    '  "日期": "送印时间，格式 YYYY-MM-DD（如 2026-10-14）；年份只写两位的（如 26年）按 20xx 补全",',
    '  "编号": "右上角红色印刷编号（如 2666112），没有就填空字符串",',
    '  "部门名称": "部门名称栏的手写内容",',
    '  "材料名称": "材料名称栏的手写内容",',
    '  "页数": "页数栏小写数字（整数）；被划掉的旧数字不算，以改后的为准",',
    '  "份数": "份数栏小写数字（整数）；被划掉的旧数字不算，以改后的为准",',
    '  "纸张规格": "纸张规格/纸型栏，如 A4、B4、8K",',
    '  "备注": "新版单子的备注栏照写（如 单面）；老版单子的“胶印/复印”“单面/双面”栏只写手写选中的那个词，用空格隔开（如 复印 单面）；没有就填空字符串",',
    '  "uncertain": ["没把握的字段名，比如字迹潦草、涂改、被划掉的字段；都有把握就填 []"]',
    '}',
    '规则：',
    '1. 申印人、部门负责人、主管领导等签名人名一律不要提取，也不要写进 uncertain。',
    '2. 页数、份数的小写没写、但大写有字的，按大写换算成阿拉伯数字填入。',
    '3. 只要某字段有涂改、字迹潦草或看不清，就把该字段名放进 uncertain 数组，同时仍然给出你判断最可能的值。',
    '4. uncertain 数组只能从这 8 个字段名里选：日期、编号、部门名称、材料名称、页数、份数、纸张规格、备注；别的一律不要写。',
    '5. 送印时间按“年 月 日”手写识别：年份一般是 2025 或 2026（写 26 的按 2026）；年份写得很潦草、分不清是 2025 还是 2026 的按 2026 填，并把 日期 放进 uncertain；年份清楚就不要标 日期。',
    '6. 不确定的字段宁可放进 uncertain，也不要乱猜；部门名称、材料名称是手写连笔，认不准就标。',
    '7. 老版单子（没有红色编号的那种）同样按上面的字段输出，审批编号等多余栏不用管。'
  ].join('\n');

  // ---- 限定词（候选词表）：部门名称默认只认 高一/高二/高三，材料名称可留空 ----
  var DEFAULT_DEPT_WORDS = '高一,高二,高三';

  function parseWords(s) {
    return String(s == null ? '' : s).split(/[\s,，、;；\/]+/).map(function (x) { return x.trim(); }).filter(function (x) { return !!x; });
  }

  function currentWordLists() {
    var st = (typeof state !== 'undefined' && state.settings) ? state.settings : {};
    var d = st.deptWords === undefined ? DEFAULT_DEPT_WORDS : st.deptWords;
    return { dept: parseWords(d), mat: parseWords(st.matWords || '') };
  }

  function matchWords(value, words) {
    if (!value || !words.length) return value;
    for (var i = 0; i < words.length; i++) if (words[i] === value) return value;
    for (var j = 0; j < words.length; j++) if (value.indexOf(words[j]) >= 0) return words[j];
    return value; // 没匹配上就原样保留（会被标待核对）
  }

  /** 基础提示词 + 本次设置的限定词规则 */
  function buildPrompt(settings) {
    var lines = PROMPT.split('\n');
    var st = settings || {};
    var dw = parseWords(st.deptWords === undefined ? DEFAULT_DEPT_WORDS : st.deptWords);
    var mw = parseWords(st.matWords || '');
    if (dw.length) {
      lines.push('8. 「部门名称」只填这几个词里的一个：' + dw.join('、') + '。手写的部门名可能带前缀或很潦草（比如“文理高一”），要判断出对应的词后统一填词表里的词；判断不出来就填最像的词并放进 uncertain。');
    }
    if (mw.length) {
      lines.push('9. 「材料名称」只填这几个词里的一个：' + mw.join('、') + '。手写内容不是词表原词时选最像的并放进 uncertain；完全判断不了就填最像的并放进 uncertain。');
    }
    return lines.join('\n');
  }

  // 演示模式：6 张真实审批单照片的 SHA-1 -> 识别结果样例（仅用于体验流程）
  var MOCK_TABLE = {
    'c62ed9cf86952a5429e21ffcfa9c7496360714b4': {
      '日期': '2025-06-27', '编号': '', '部门名称': '总务处', '材料名称': '校服征订调查',
      '页数': 1, '份数': 100, '纸张规格': 'B4', '备注': '复印 单面',
      'uncertain': ['材料名称', '页数', '纸张规格']
    },
    '892454eae71c66369d3a348ca3d5c7d4df1c80fd': {
      '日期': '2026-10-19', '编号': '2666107', '部门名称': '训导高一', '材料名称': '测温记录本',
      '页数': 1, '份数': 700, '纸张规格': 'A4', '备注': '',
      'uncertain': ['部门名称', '材料名称']
    },
    'af011f1bdfa0eb2de9806596b175d39aba3487e8': {
      '日期': '2026-10-09', '编号': '2666110', '部门名称': '文理高一', '材料名称': '作业',
      '页数': 11, '份数': 171, '纸张规格': 'A4', '备注': '',
      'uncertain': ['部门名称']
    },
    '5a24e0b10675b199078ed8c31814dbadf412c5b1': {
      '日期': '2026-10-13', '编号': '2666111', '部门名称': '文理高一', '材料名称': '培优材料',
      '页数': 2, '份数': 160, '纸张规格': 'A4', '备注': '单面',
      'uncertain': ['部门名称', '材料名称']
    },
    'c033c827b5f59978cf3b1525d7d42fcd008e17bb': {
      '日期': '2026-10-14', '编号': '2666112', '部门名称': '文理高一', '材料名称': '英语单词',
      '页数': 8, '份数': 120, '纸张规格': 'A4', '备注': '单面',
      'uncertain': ['部门名称']
    },
    '809bc68cdb5305fcdf980f36d25bb05a935d39fe': {
      '日期': '2026-10-14', '编号': '2666113', '部门名称': '文理高一', '材料名称': '英语',
      '页数': 4, '份数': 600, '纸张规格': 'A4', '备注': '',
      'uncertain': ['部门名称', '送印时间']
    }
  };

  // ======================= 小工具 =======================
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function uid() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 2200);
  }

  // ======================= 存储 =======================
  function loadRecords() {
    try { var v = JSON.parse(localStorage.getItem(LS_RECORDS) || '[]'); return Array.isArray(v) ? v : []; }
    catch (e) { return []; }
  }
  function saveRecords() { localStorage.setItem(LS_RECORDS, JSON.stringify(state.records)); }

  function defaultSettings() {
    return { provider: 'siliconflow', apiKey: '', model: '', baseUrl: '', deptWords: '高一,高二,高三', matWords: '' };
  }
  function loadSettings() {
    var s = defaultSettings();
    try {
      var v = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
      if (v && typeof v === 'object') {
        if (PROVIDERS[v.provider]) s.provider = v.provider;
        if (typeof v.apiKey === 'string') s.apiKey = v.apiKey;
        if (typeof v.model === 'string') s.model = v.model;
        if (typeof v.baseUrl === 'string') s.baseUrl = v.baseUrl;
        if (typeof v.deptWords === 'string') s.deptWords = v.deptWords;
        if (typeof v.matWords === 'string') s.matWords = v.matWords;
      }
    } catch (e) { /* ignore */ }
    return s;
  }
  function saveSettings() { localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings)); }

  // ======================= 字段处理 =======================
  function normDate(v) {
    var raw = String(v == null ? '' : v).trim();
    var s = raw.replace(/[年月]/g, '-').replace(/日/g, '').replace(/[./]/g, '-').replace(/\s+/g, '');
    var m = s.match(/^(\d{2,4})-(\d{1,2})-(\d{1,2})$/);
    if (m) {
      var y = m[1];
      if (y.length === 2) y = '20' + y;
      return y + '-' + pad2(parseInt(m[2], 10)) + '-' + pad2(parseInt(m[3], 10));
    }
    return raw;
  }
  function normInt(v) {
    var raw = String(v == null ? '' : v).trim();
    var s = raw.replace(/[,，\s]/g, '');
    var m = s.match(/-?\d+/);
    return m ? String(parseInt(m[0], 10)) : raw;
  }
  function normPaper(v) {
    return String(v == null ? '' : v).trim().replace(/[\s.。]+/g, '').replace(/纸$/, '').toUpperCase();
  }
  function normCode(v) {
    var s = String(v == null ? '' : v).trim();
    var d = s.replace(/\D/g, '');
    return d.length >= 4 ? d : s;
  }
  function normText(v) { return String(v == null ? '' : v).trim().replace(/\s+/g, ' '); }

  function pick(raw, keys) {
    for (var i = 0; i < keys.length; i++) {
      if (raw[keys[i]] !== undefined && raw[keys[i]] !== null && String(raw[keys[i]]).trim() !== '') return raw[keys[i]];
    }
    for (var j = 0; j < keys.length; j++) {
      if (raw[keys[j]] !== undefined && raw[keys[j]] !== null) return raw[keys[j]];
    }
    return '';
  }

  /** 把模型返回的原始对象规整成一条记录，附带 uncertain 列表（模型判断 + 代码兜底校验） */
  function buildRecord(raw, opts) {
    raw = raw || {};
    var rec = {
      '日期': normDate(pick(raw, ['日期', '送印时间', '时间'])),
      '编号': normCode(pick(raw, ['编号', '审批编号'])),
      '部门名称': normText(pick(raw, ['部门名称', '部门'])),
      '材料名称': normText(pick(raw, ['材料名称', '名称'])),
      '页数': normInt(pick(raw, ['页数'])),
      '份数': normInt(pick(raw, ['份数'])),
      '纸张规格': normPaper(pick(raw, ['纸张规格', '纸型', '纸型规格'])),
      '备注': normText(pick(raw, ['备注']))
    };
    var wl = currentWordLists();
    if (wl.dept.length) rec['部门名称'] = matchWords(rec['部门名称'], wl.dept);
    if (wl.mat.length) rec['材料名称'] = matchWords(rec['材料名称'], wl.mat);
    var unc = raw['uncertain'];
    if (typeof unc === 'string') unc = unc.split(/[,，、;；\s]+/);
    if (!Array.isArray(unc)) unc = [];
    var list = [];
    function mark(f) { if (list.indexOf(f) < 0) list.push(f); }
    unc.forEach(function (u) {
      var f = String(u == null ? '' : u).trim();
      if (f === '送印时间' || f === '时间') f = '日期';
      if (f === '纸型' || f === '纸型规格') f = '纸张规格';
      if (f === '部门') f = '部门名称';
      if (f === '名称') f = '材料名称';
      if (FIELDS.indexOf(f) >= 0) mark(f);
    });
    REQUIRED.forEach(function (f) { if (!rec[f]) mark(f); });
    if (rec['日期'] && !/^\d{4}-\d{2}-\d{2}$/.test(rec['日期'])) mark('日期');
    if (rec['页数'] && !/^\d+$/.test(rec['页数'])) mark('页数');
    if (rec['份数'] && !/^\d+$/.test(rec['份数'])) mark('份数');
    // 手写的部门/材料名连笔多、模型最容易认错，默认提示核对（skipDefault 用于已核对过的保存/导入）
    if (!(opts && opts.skipDefault)) { mark('部门名称'); mark('材料名称'); }
    if (!(opts && opts.skipDefault)) {
      if (wl.dept.length && rec['部门名称'] && wl.dept.indexOf(rec['部门名称']) < 0) mark('部门名称');
      if (wl.mat.length && rec['材料名称'] && wl.mat.indexOf(rec['材料名称']) < 0) mark('材料名称');
    }
    rec.uncertain = list;
    return rec;
  }

  /** 解析模型返回的 content（可能是纯 JSON、带 ``` 围栏、或夹了几句话） */
  function parseModelContent(content) {
    if (Array.isArray(content)) {
      content = content.map(function (c) { return typeof c === 'string' ? c : (c && c.text) || ''; }).join('');
    }
    var s = String(content == null ? '' : content).trim();
    s = s.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
    try { return JSON.parse(s); } catch (e1) { /* try harder */ }
    var i = s.indexOf('{'), j = s.lastIndexOf('}');
    if (i >= 0 && j > i) {
      var t = s.slice(i, j + 1);
      try { return JSON.parse(t); } catch (e2) { /* try fix trailing commas */ }
      try { return JSON.parse(t.replace(/,\s*([}\]])/g, '$1')); } catch (e3) { /* fallthrough */ }
    }
    throw new Error('模型返回的内容不是 JSON：' + s.slice(0, 100));
  }

  // ======================= 识别调用 =======================
  function getProviderCfg(settings) {
    var p = PROVIDERS[settings.provider] || PROVIDERS.siliconflow;
    var url = p.url, model = settings.model || p.model;
    if (settings.provider === 'custom') {
      url = String(settings.baseUrl || '').trim();
      model = settings.model || '';
    }
    return { url: url, model: model };
  }

  function sha1Hex(buf) {
    return crypto.subtle.digest('SHA-1', buf).then(function (dig) {
      return Array.prototype.map.call(new Uint8Array(dig), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }

  function callVision(dataUrl, settings, rawFile) {
    if (settings.provider === 'mock') {
      return rawFile.arrayBuffer().then(sha1Hex).then(function (hex) {
        var hit = MOCK_TABLE[hex];
        if (hit) return JSON.parse(JSON.stringify(hit));
        return { '日期': '', '编号': '', '部门名称': '', '材料名称': '', '页数': '', '份数': '', '纸张规格': '', '备注': '',
          'uncertain': ['日期', '部门名称', '材料名称', '页数', '份数', '纸张规格'] };
      });
    }
    var cfg = getProviderCfg(settings);
    if (!settings.apiKey) return Promise.reject(new Error('还没填 API Key，请点右上角「⚙ 设置」填写'));
    if (!cfg.url) return Promise.reject(new Error('接口地址没填（到「⚙ 设置」里填）'));
    if (!cfg.model) return Promise.reject(new Error('模型名没填（到「⚙ 设置」里填）'));
    var body = {
      model: cfg.model,
      messages: [{
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: dataUrl } },
          { type: 'text', text: buildPrompt(settings) }
        ]
      }],
      temperature: 0.01,
      max_tokens: 512
    };
    var attempt = 0;
    function tryOnce() {
      attempt++;
      return fetch(cfg.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + settings.apiKey },
        body: JSON.stringify(body)
      }).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) {
            var e = new Error('接口返回 ' + res.status + '：' + t.slice(0, 150));
            e.httpStatus = res.status;
            throw e;
          });
        }
        return res.json();
      }).then(function (data) {
        var msg = data && data.choices && data.choices[0] && data.choices[0].message;
        return parseModelContent(msg ? msg.content : '');
      }).catch(function (err) {
        // 网络错误或 5xx 重试一次
        var retryable = (err && (err.name === 'TypeError' || err.name === 'NetworkError' || (err.httpStatus && err.httpStatus >= 500)));
        if (retryable && attempt < 2) { return sleep(800).then(tryOnce); }
        throw err;
      });
    }
    return tryOnce();
  }

  /** 压缩图片到最长边 maxSide 的 JPEG dataURL（顺带把 EXIF 方向转正） */
  function fileToDataUrl(file, maxSide) {
    maxSide = maxSide || 1280;
    var getBmp = (typeof createImageBitmap === 'function')
      ? createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return createImageBitmap(file); })
      : Promise.reject(new Error('browser too old'));
    return getBmp.then(function (bmp) {
      var scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      var w = Math.max(1, Math.round(bmp.width * scale));
      var h = Math.max(1, Math.round(bmp.height * scale));
      var cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);
      if (bmp.close) bmp.close();
      return cv.toDataURL('image/jpeg', 0.85);
    });
  }

  // ======================= 状态 =======================
  var state = { records: loadRecords(), settings: loadSettings(), cards: [] };
  var selState = {};     // record.id -> 是否勾选（缺省为勾选）
  var editingId = null;

  // ======================= 卡片渲染 =======================
  var cardsEl, scanActionsEl;

  function findCard(cid) {
    for (var i = 0; i < state.cards.length; i++) if (state.cards[i].cid === cid) return state.cards[i];
    return null;
  }

  function buildCardEl(card) {
    var el = document.createElement('div');
    el.className = 'card';
    el.dataset.cid = card.cid;
    var h = '';
    h += '<div class="card-head">';
    h += '<img class="thumb" alt="" src="' + (card.dataUrl || '') + '">';
    h += '<div class="card-meta"><div class="file-name">' + esc(card.name) + '</div>';
    if (card.status === 'recognizing') {
      h += '<div class="status recognizing">识别中…</div>';
    } else if (card.status === 'error') {
      h += '<div class="status error">识别失败：' + esc(card.error) + '</div>';
    } else {
      h += '<div class="status done">识别完成' + (card.rec.uncertain.length ? '（红框字段请核对）' : '') + '</div>';
    }
    h += '</div>';
    h += '<button class="btn small" type="button" data-act="drop">删除</button>';
    h += '</div>';

    if (card.status === 'done') {
      h += '<div class="fields">';
      FIELDS.forEach(function (f) {
        var unc = card.rec.uncertain.indexOf(f) >= 0;
        var cls = 'field' + ((f === '部门名称' || f === '材料名称') ? ' wide' : '') + (unc ? ' uncertain' : '');
        var num = (f === '页数' || f === '份数') ? ' inputmode="numeric"' : '';
        h += '<label class="' + cls + '">';
        h += '<span class="field-label">' + esc(f) + ' <em class="badge">待核对</em></span>';
        h += '<input type="text" data-field="' + esc(f) + '" value="' + esc(card.rec[f]) + '" placeholder="' + esc(FIELD_HINTS[f] || '') + '"' + num + '>';
        h += '</label>';
      });
      h += '</div>';
      h += '<div class="card-foot">';
      h += '<button class="btn primary" type="button" data-act="save">保存这条</button>';
      h += '<span class="unc-note' + (card.rec.uncertain.length ? '' : ' hidden') + '">红框字段没认准，核对后保存</span>';
      h += '</div>';
    }
    el.innerHTML = h;
    return el;
  }

  function refreshCard(card) {
    var old = cardsEl.querySelector('.card[data-cid="' + card.cid + '"]');
    var el = buildCardEl(card);
    card._el = el;
    if (old) old.replaceWith(el); else cardsEl.appendChild(el);
    refreshScanActions();
  }

  function refreshScanActions() {
    var n = state.cards.filter(function (c) { return c.status === 'done'; }).length;
    var busy = state.cards.some(function (c) { return c.status === 'recognizing'; });
    scanActionsEl.classList.toggle('hidden', n === 0);
    $('btnSaveAll').disabled = n === 0;
    $('btnSaveAll').textContent = busy ? '识别中…（已好 ' + n + ' 张）' : '全部保存（' + n + ' 张）';
  }

  var recQueue = [];
  var recWorking = false;

  function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    files.forEach(function (file) {
      var card = { cid: uid(), name: file.name || '照片', dataUrl: '', status: 'recognizing', error: '', rec: null, file: file };
      state.cards.push(card);
      refreshCard(card);
      recQueue.push(card);
    });
    pumpQueue();
  }

  // 逐张排队识别：一次只发一个请求，避免并发把接口打挂/触发限流
  function pumpQueue() {
    if (recWorking) return;
    var card = recQueue.shift();
    if (!card) return;
    recWorking = true;
    var file = card.file;
    fileToDataUrl(file).then(function (dataUrl) {
      card.dataUrl = dataUrl;
      var img = card._el && card._el.querySelector('.thumb');
      if (img) img.src = dataUrl;
      return callVision(dataUrl, state.settings, file);
    }).then(function (raw) {
      if (state.cards.indexOf(card) < 0) return;
      card.rec = buildRecord(raw);
      card.status = 'done';
      refreshCard(card);
    }).catch(function (err) {
      if (state.cards.indexOf(card) < 0) return;
      card.status = 'error';
      card.error = (err && err.message) || String(err);
      refreshCard(card);
    }).then(function () {
      recWorking = false;
      refreshScanActions();
      pumpQueue();
    });
  }

  function saveCard(card) {
    var el = card._el;
    if (!el || !card.rec) return;
    var rec = {};
    FIELDS.forEach(function (f) {
      var inp = el.querySelector('input[data-field="' + f + '"]');
      rec[f] = inp ? inp.value : '';
    });
    rec.uncertain = card.rec.uncertain.slice();
    var finalRec = buildRecord(rec, { skipDefault: true });
    finalRec.id = uid();
    finalRec.created = Date.now();
    state.records.push(finalRec);
    saveRecords();
    dropCard(card);
    renderList();
    toast('已保存 1 条，共 ' + state.records.length + ' 条');
  }

  function dropCard(card) {
    if (card._el && card._el.parentNode) card._el.parentNode.removeChild(card._el);
    state.cards = state.cards.filter(function (c) { return c.cid !== card.cid; });
    recQueue = recQueue.filter(function (c) { return c.cid !== card.cid; });
    refreshScanActions();
  }

  // ======================= 记录列表 =======================
  function selectedRecords() {
    return state.records.filter(function (r) { return selState[r.id] !== false; });
  }

  function updateSummary() {
    var total = state.records.length;
    var unc = state.records.filter(function (r) { return (r.uncertain || []).length; }).length;
    var sel = selectedRecords().length;
    $('tabCount').textContent = String(total);
    $('listSummary').textContent = total ? ('共 ' + total + ' 条，已选 ' + sel + ' 条' + (unc ? '，其中待核对 ' + unc + ' 条' : '')) : '';
    $('btnExportSel').textContent = '导出所选（' + sel + '）';
    $('btnExportSel').disabled = sel === 0;
    $('btnExportAll').disabled = total === 0;
  }

  function renderList() {
    var box = $('listBox');
    var recs = state.records;
    if (!recs.length) {
      box.innerHTML = '<div class="empty">还没有记录，去「拍照录入」拍一张吧</div>';
      updateSummary();
      return;
    }
    var h = '';
    recs.forEach(function (r) {
      var unc = r.uncertain || [];
      var checked = selState[r.id] !== false;
      h += '<div class="rec" data-id="' + esc(r.id) + '">';
      h += '<input type="checkbox" class="rec-chk"' + (checked ? ' checked' : '') + '>';
      h += '<div class="rec-main">';
      h += '<div class="rec-l1"><span class="rec-date">' + esc(r['日期'] || '（无日期）') + '</span>';
      if (r['编号']) h += '<span class="rec-code">No.' + esc(r['编号']) + '</span>';
      if (unc.length) h += '<span class="warn">⚠ 待核对：' + esc(unc.join('、')) + '</span>';
      h += '</div>';
      h += '<div class="rec-l2">' + esc(r['部门名称']) + ' · ' + esc(r['材料名称']) + '</div>';
      h += '<div class="rec-l3">页数 ' + esc(r['页数']) + ' · 份数 ' + esc(r['份数']) + ' · ' + esc(r['纸张规格']) + (r['备注'] ? ' · ' + esc(r['备注']) : '') + '</div>';
      h += '</div>';
      h += '<div class="rec-ops"><button class="btn" type="button" data-act="edit">编辑</button><button class="btn danger" type="button" data-act="del">删除</button></div>';
      h += '</div>';
    });
    box.innerHTML = h;
    updateSummary();
  }

  function exportRecords(records) {
    if (!records.length) { toast('没有可导出的记录'); return; }
    var header = ['序号', '日期', '编号', '部门名称', '材料名称', '页数', '份数', '纸张规格', '备注', '待核对'];
    var aoa = [header];
    records.forEach(function (r, i) {
      aoa.push([
        i + 1, r['日期'] || '', r['编号'] || '', r['部门名称'] || '', r['材料名称'] || '',
        r['页数'] === '' ? '' : Number(r['页数']), r['份数'] === '' ? '' : Number(r['份数']),
        r['纸张规格'] || '', r['备注'] || '', (r.uncertain || []).join('、')
      ]);
    });
    var ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 6 }, { wch: 12 }, { wch: 10 }, { wch: 14 }, { wch: 18 }, { wch: 6 }, { wch: 6 }, { wch: 10 }, { wch: 12 }, { wch: 16 }];
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '印刷审批单');
    var d = new Date();
    var fn = '印刷审批单_' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' + pad2(d.getHours()) + pad2(d.getMinutes()) + '.xlsx';
    XLSX.writeFile(wb, fn);
    toast('已导出 ' + records.length + ' 条');
  }

  // ======================= 编辑弹窗 =======================
  function openEdit(rec) {
    editingId = rec.id;
    var box = $('editFields');
    var h = '<div class="fields">';
    FIELDS.forEach(function (f) {
      var unc = (rec.uncertain || []).indexOf(f) >= 0;
      var cls = 'field' + ((f === '部门名称' || f === '材料名称') ? ' wide' : '') + (unc ? ' uncertain' : '');
      var num = (f === '页数' || f === '份数') ? ' inputmode="numeric"' : '';
      h += '<label class="' + cls + '">';
      h += '<span class="field-label">' + esc(f) + ' <em class="badge">待核对</em></span>';
      h += '<input type="text" data-efield="' + esc(f) + '" value="' + esc(rec[f]) + '"' + num + '>';
      h += '</label>';
    });
    h += '</div>';
    box.innerHTML = h;
    $('editDlg').showModal();
  }

  function saveEdit() {
    var rec = null;
    for (var i = 0; i < state.records.length; i++) if (state.records[i].id === editingId) rec = state.records[i];
    if (!rec) { $('editDlg').close(); return; }
    var raw = {};
    FIELDS.forEach(function (f) {
      var inp = $('editFields').querySelector('input[data-efield="' + f + '"]');
      raw[f] = inp ? inp.value : '';
    });
    var unc = [];
    $('editFields').querySelectorAll('.field.uncertain').forEach(function (l) {
      var inp = l.querySelector('input');
      if (inp) unc.push(inp.getAttribute('data-efield'));
    });
    raw.uncertain = unc;
    var built = buildRecord(raw, { skipDefault: true });
    built.id = rec.id;
    built.created = rec.created;
    for (var k = 0; k < state.records.length; k++) if (state.records[k].id === rec.id) state.records[k] = built;
    saveRecords();
    renderList();
    $('editDlg').close();
    toast('已修改');
  }

  // ======================= 设置 =======================
  function openSettings() {
    $('setProvider').value = state.settings.provider;
    $('setApiKey').value = state.settings.apiKey || '';
    $('setModel').value = state.settings.model || '';
    $('setBaseUrl').value = state.settings.baseUrl || '';
    $('setDeptWords').value = state.settings.deptWords === undefined ? DEFAULT_DEPT_WORDS : state.settings.deptWords;
    $('setMatWords').value = state.settings.matWords || '';
    syncProviderFields();
    $('settingsDlg').showModal();
  }

  function syncProviderFields() {
    var p = $('setProvider').value;
    var cfg = PROVIDERS[p] || PROVIDERS.siliconflow;
    $('rowApiKey').classList.toggle('hidden', p === 'mock');
    $('rowModel').classList.toggle('hidden', p === 'mock');
    $('rowBaseUrl').classList.toggle('hidden', p !== 'custom');
    $('setModel').placeholder = cfg.model || '模型名';
    $('providerNote').textContent = PROVIDER_NOTE[p] || '';
  }

  function saveSettingsFromForm() {
    state.settings = {
      provider: $('setProvider').value,
      apiKey: $('setApiKey').value.trim(),
      model: $('setModel').value.trim(),
      baseUrl: $('setBaseUrl').value.trim(),
      deptWords: $('setDeptWords').value.trim(),
      matWords: $('setMatWords').value.trim()
    };
    saveSettings();
    refreshSetupWarn();
    $('settingsDlg').close();
    toast('设置已保存');
  }

  function refreshSetupWarn() {
    var s = state.settings;
    var needKey = s.provider !== 'mock' && !s.apiKey;
    $('setupWarn').classList.toggle('hidden', !needKey);
  }

  function exportBackup() {
    var data = { app: 'pysop-print', exportedAt: new Date().toISOString(), records: state.records,
      settings: { provider: state.settings.provider, model: state.settings.model, baseUrl: state.settings.baseUrl } };
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    var d = new Date();
    a.download = '印刷审批单备份_' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function importBackup(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(String(reader.result || ''));
        var recs = Array.isArray(data) ? data : data.records;
        if (!Array.isArray(recs)) throw new Error('文件格式不对');
        if (!confirm('导入 ' + recs.length + ' 条记录，覆盖当前 ' + state.records.length + ' 条？')) return;
        state.records = recs.map(function (r) { var x = buildRecord(r, { skipDefault: true }); x.id = r.id || uid(); x.created = r.created || Date.now(); return x; });
        saveRecords();
        renderList();
        toast('已导入 ' + recs.length + ' 条');
      } catch (e) { alert('导入失败：' + e.message); }
    };
    reader.readAsText(file);
  }

  // ======================= 事件绑定 =======================
  function init() {
    cardsEl = $('cards');
    scanActionsEl = $('scanActions');

    // 标签页切换
    document.querySelectorAll('.tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.querySelectorAll('.tab').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        var tab = btn.getAttribute('data-tab');
        $('tabScan').classList.toggle('hidden', tab !== 'scan');
        $('tabList').classList.toggle('hidden', tab !== 'list');
        if (tab === 'list') renderList();
      });
    });

    // 选择图片
    $('camInput').addEventListener('change', function (e) { handleFiles(e.target.files); e.target.value = ''; });
    $('albumInput').addEventListener('change', function (e) { handleFiles(e.target.files); e.target.value = ''; });

    // 卡片区：输入时去掉红框；按钮
    cardsEl.addEventListener('input', function (e) {
      var t = e.target;
      if (!t || !t.getAttribute || !t.getAttribute('data-field')) return;
      var el = t.closest('.card');
      var card = el && findCard(el.dataset.cid);
      if (!card || !card.rec) return;
      var f = t.getAttribute('data-field');
      var idx = card.rec.uncertain.indexOf(f);
      if (idx >= 0) {
        card.rec.uncertain.splice(idx, 1);
        var wrap = t.closest('.field');
        if (wrap) wrap.classList.remove('uncertain');
        var note = el.querySelector('.unc-note');
        if (note && card.rec.uncertain.length === 0) note.classList.add('hidden');
      }
    });
    cardsEl.addEventListener('click', function (e) {
      var badge = e.target.closest ? e.target.closest('.badge') : null;
      if (badge) {
        // 点「待核对」徽标 = 已核对无误，清掉该字段的红框
        var wrap = badge.closest('.field');
        var inp = wrap && wrap.querySelector('input[data-field]');
        var cel = badge.closest('.card');
        var c = cel && findCard(cel.dataset.cid);
        if (wrap && inp && c && c.rec) {
          var f = inp.getAttribute('data-field');
          var k = c.rec.uncertain.indexOf(f);
          if (k >= 0) c.rec.uncertain.splice(k, 1);
          wrap.classList.remove('uncertain');
          var note = cel.querySelector('.unc-note');
          if (note && c.rec.uncertain.length === 0) note.classList.add('hidden');
        }
        return;
      }
      var btn = e.target.closest('button[data-act]');
      if (!btn) return;
      var el = btn.closest('.card');
      var card = el && findCard(el.dataset.cid);
      if (!card) return;
      var act = btn.getAttribute('data-act');
      if (act === 'save') saveCard(card);
      else if (act === 'drop') dropCard(card);
    });
    $('btnSaveAll').addEventListener('click', function () {
      var list = state.cards.filter(function (c) { return c.status === 'done'; });
      if (!list.length) { toast('没有可保存的识别结果'); return; }
      list.forEach(function (c) { saveCard(c); });
    });

    // 记录列表
    $('chkAll').addEventListener('change', function (e) {
      var checked = e.target.checked;
      state.records.forEach(function (r) { selState[r.id] = checked; });
      renderList();
    });
    $('listBox').addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.classList || !t.classList.contains('rec-chk')) return;
      var recEl = t.closest('.rec');
      if (recEl) selState[recEl.dataset.id] = t.checked;
      updateSummary();
    });
    $('listBox').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn) return;
      var recEl = btn.closest('.rec');
      if (!recEl) return;
      var id = recEl.dataset.id;
      var act = btn.getAttribute('data-act');
      var rec = null;
      state.records.forEach(function (r) { if (r.id === id) rec = r; });
      if (!rec) return;
      if (act === 'edit') openEdit(rec);
      else if (act === 'del') {
        if (!confirm('删除这条记录？')) return;
        state.records = state.records.filter(function (r) { return r.id !== id; });
        saveRecords(); renderList(); toast('已删除');
      }
    });
    $('btnExportSel').addEventListener('click', function () { exportRecords(selectedRecords()); });
    $('btnExportAll').addEventListener('click', function () { exportRecords(state.records.slice()); });

    // 编辑弹窗
    $('editFields').addEventListener('click', function (e) {
      var badge = e.target.closest ? e.target.closest('.badge') : null;
      if (!badge) return;
      var wrap = badge.closest('.field');
      if (wrap) wrap.classList.remove('uncertain');
    });
    $('editFields').addEventListener('input', function (e) {
      var t = e.target;
      if (!t || !t.getAttribute || !t.getAttribute('data-efield')) return;
      var wrap = t.closest('.field');
      if (wrap) wrap.classList.remove('uncertain');
    });
    $('btnEditSave').addEventListener('click', saveEdit);
    // 点弹窗背景关闭
    ['settingsDlg', 'editDlg'].forEach(function (id) {
      var d = $(id);
      d.addEventListener('click', function (e) { if (e.target === d) d.close(); });
    });

    // 设置弹窗
    $('btnSettings').addEventListener('click', openSettings);
    $('setProvider').addEventListener('change', syncProviderFields);
    $('btnSettingsSave').addEventListener('click', saveSettingsFromForm);
    $('btnExportBackup').addEventListener('click', exportBackup);
    $('importBackupInput').addEventListener('change', function (e) {
      if (e.target.files && e.target.files[0]) importBackup(e.target.files[0]);
      e.target.value = '';
    });
    $('btnClear').addEventListener('click', function () {
      if (!state.records.length) { toast('没有记录'); return; }
      if (!confirm('确定清空全部 ' + state.records.length + ' 条记录？建议先导出备份。')) return;
      state.records = [];
      saveRecords(); renderList(); toast('已清空');
    });

    refreshSetupWarn();
    renderList();
  }

  // 暴露给自动化测试用
  window.__printApp = {
    buildRecord: buildRecord,
    parseModelContent: parseModelContent,
    normDate: normDate,
    normInt: normInt,
    normPaper: normPaper,
    normCode: normCode,
    buildPrompt: buildPrompt,
    parseWords: parseWords,
    state: state
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
