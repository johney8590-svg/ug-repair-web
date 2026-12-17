/**
 * UG 門市修繕進度系統 — 後端 (Google Apps Script Web App)
 * 架構沿用「文宣申請系統」：純 JSON API、token/admin 驗證、
 * 附件分頁存 base64、LINE Messaging API 群組推播、Script Properties 存敏感設定。
 *
 * ⚠ 資安：所有 token / 密碼 一律存 Script Properties，禁止寫進前端。
 *   前端用 text/plain POST（避免 CORS preflight），token 放 body。
 */

// ── 預設設定（實際值請存 Script Properties，這裡只是 fallback / 種子資料）──
var CONFIG = {
  SHEET_NAME: '門市修繕進度系統',
  API_TOKEN: 'rp_8sK2mVq7Xz4Pd',      // 門市端共用 token（存 Script Properties: API_TOKEN）
  ADMIN_KEY: 'UGfix-7Q2x9',           // 管理端通行金鑰（＝前端連結 ?m= 的值；無密碼登入，有連結即可進）
  // 門市／督導主檔＝Google 試算表「門店資料表_UG」（三套系統共用，Script Properties 可覆寫）
  MASTER_SHEET_ID: '1MMsKbGNR1gEnI04TLBpv3SR47bqh5CYrd1RSVwohdT4',
  MASTER_SHEET_GID: 1076844819,
};

// 同步後一併通知的另外兩套系統（帶 noFanout 避免互相呼叫成無限迴圈）
var PEER_SYSTEMS = [
  { name: '文宣申請系統',
    url:  'https://script.google.com/macros/s/AKfycbwn-hiS6mPpxw3BmZCqTmH211g0AwI7KW7xiBMzWyYXdymk5eBYCeL3eRZq6kz1u9yrRw/exec',
    auth: { token: 'pr_kQ7mZ2xV9tLpA4nBwR8sYcEf' } },
  { name: '門市物料異常回報系統',
    url:  'https://script.google.com/macros/s/AKfycbzyZqkKtYuSuMUv31cAaHC3JZU33Gk8ETYvjWtowQ2pn6EfVMv771_biO2V6kH0lgGf/exec',
    auth: { token: 'gkt00TlVXvaARtTtBthQ9MUechEw' } }
];

// 狀態定義（順序＝流程）
var STATUS = ['待處理', '處理中', '更換負責單位', '待討論', '已結案'];
//            0          1         2(改相關單位自動帶入)  3(無法修繕需討論)  4
var STATUS_DISCUSS = '待討論';
var STATUS_CLOSED  = '已結案';
var STATUS_UNIT    = '更換負責單位';
var STATUS_SUPP    = '待補件';   // 總部要求門市補照片／說明；只能由「要求門市補件」進入，門市補完自動回到原狀態

// 報修項目（依分區）種子；每筆 [報修項目, 報修單位, 需設備編號(1/0)]
// 可由管理端覆寫，存 Script Properties: ZONES_CONFIG。zones 順序＝物件鍵順序。
var DEFAULT_ZONES = {
  '備料區':[['地板','工務',0],['電燈','工務',0],['牆壁','工務',0],['天花板','工務',0],['冷氣','工務',0],['濾心','採購',0],['生飲/自來水','工務',0],['水槽/水管','工務',0],['冷凍冰箱','採購',0],['冷藏冰箱','採購',0],['電磁爐','採購',1],['電子秤','採購',0],['製冰機','採購',1],['煮茶壺','採購',0],['煮茶機','採購',1]],
  '製作區':[['地板','工務',0],['電燈','工務',0],['牆壁','工務',0],['天花板','工務',0],['工作台','採購',0],['儲冰槽','採購',0],['生飲/自來水','工務',0],['水槽/水管','工務',0],['洗杯器','工務',0],['封口機','採購',1],['蒸汽機','採購',1],['均質機','採購',1],['智能茶飲機','採購',1]],
  '櫃台區':[['地板','工務',0],['電燈','工務',0],['牆壁','工務',0],['天花板','工務',0],['文字架','工務',0],['杯貼標籤機','資訊',0],['發票出單機','資訊',0],['桌上掃碼器','資訊',0],['叫號器','資訊',0],['悠遊卡機','資訊',0],['電視機','資訊',0],['UE平台','資訊',0],['FP平台','資訊',0],['餐飲王系統','資訊',0]],
  '客席區':[['地板','工務',0],['電燈','工務',0],['冷氣','工務',0],['打卡牆','工務',0],['天花板','工務',0]],
  '其他':[['門相關','工務',0],['監視器','資訊',0],['香氛機','採購',0],['水塔','工務',0],['網路','資訊',0],['廁所','工務',0],['招牌','工務',0],['其他','工務',0]]
};

// 報修單位（自動由項目帶入，admin 可再改派）
var DEFAULT_UNITS = ['工務','採購','資訊'];

// 門市 → 負責督導（種子；可由管理端覆寫，存 Script Properties: STORE_DIRECTORY）
var DEFAULT_DIRECTORY = {
  '忠孝敦化店':'劉邦鑫 Benson','信義虎林店':'劉邦鑫 Benson','信義永吉店':'劉邦鑫 Benson','站前南陽店':'劉邦鑫 Benson','士林捷運店':'劉邦鑫 Benson','林口長庚店':'劉邦鑫 Benson','中山南西店':'劉邦鑫 Benson',
  '羅東民權店':'林雨慈 Ivory','台北大巨蛋店':'林雨慈 Ivory','宜蘭礁溪店':'林雨慈 Ivory',
  '新店民權店':'呂韋興 Robert','台北西湖店':'呂韋興 Robert','蘆洲光華店':'呂韋興 Robert','中和南勢角店':'呂韋興 Robert','信義通化店':'呂韋興 Robert','新莊幸福店':'呂韋興 Robert','板橋中正店':'呂韋興 Robert','土城學府店':'呂韋興 Robert','汐止中興店':'呂韋興 Robert','台北大安店':'呂韋興 Robert','台北萬芳店':'呂韋興 Robert','三重正義店':'呂韋興 Robert','中山大直店':'呂韋興 Robert','永和永安市場店':'呂韋興 Robert','台北石牌店':'呂韋興 Robert','北投光明店':'呂韋興 Robert','基隆廟口店':'呂韋興 Robert','樹林中山店':'呂韋興 Robert','花蓮中山店':'呂韋興 Robert',
  '嘉義文化店':'許瑛琪 Lydia','高雄巨蛋店':'許瑛琪 Lydia','台南民生店':'許瑛琪 Lydia','斗六中山店':'許瑛琪 Lydia','高雄美麗島店':'許瑛琪 Lydia','彰化員林店':'許瑛琪 Lydia','高雄瑞隆店':'許瑛琪 Lydia','台南永康店':'許瑛琪 Lydia','台南東寧店':'許瑛琪 Lydia','虎尾林森店':'許瑛琪 Lydia','高雄鳳山店':'許瑛琪 Lydia','屏東民生店':'許瑛琪 Lydia',
  '台中逢甲店':'林凱琳 Liisa','台中勤美店':'林凱琳 Liisa','台中大里店':'林凱琳 Liisa','台中東山店':'林凱琳 Liisa','台中北平店':'林凱琳 Liisa','彰化彰基店':'林凱琳 Liisa','台中東海店':'林凱琳 Liisa','南投復興店':'林凱琳 Liisa','台中黎明店':'林凱琳 Liisa','台中豐原店':'林凱琳 Liisa','台中中科店':'林凱琳 Liisa','台中太平店':'林凱琳 Liisa','台中大甲店':'林凱琳 Liisa','台中沙鹿店':'林凱琳 Liisa',
  '中壢新生店':'劉靜蓮 Jill','新竹清大店':'劉靜蓮 Jill','中壢中原店':'劉靜蓮 Jill','新竹民生店':'劉靜蓮 Jill','桃園南崁店':'劉靜蓮 Jill','桃園中正店':'劉靜蓮 Jill','竹北博愛店':'劉靜蓮 Jill','苗栗頭份店':'劉靜蓮 Jill','桃園藝文店':'劉靜蓮 Jill','新竹金山店':'劉靜蓮 Jill','楊梅大成店':'劉靜蓮 Jill','竹北勝利店':'劉靜蓮 Jill','內壢忠孝店':'劉靜蓮 Jill','新竹新豐店':'劉靜蓮 Jill','桃園龍潭店':'劉靜蓮 Jill',
  '泰山明志店':'','平鎮中豐店':'','苗栗府前店':''
};

var REPAIR_HEADERS = ['id','createdAt','store','supervisor','occurDate','equipment','description','status','handleUnit','progressNote','repairConfirm','closeDate','supervisorConfirm','robertNote','statusHistory','updatedAt','zone','equipNo','contact','phone','supp'];
var ATT_HEADERS = ['id','repairId','kind','mime','dataUrl','createdAt'];

// ─────────────────────── 入口 ───────────────────────
function doGet(e) {
  // 供其他系統唯讀取用門市／督導對照（內容同 doPost 的 meta，本來就免 token）
  if (e && e.parameter && e.parameter.action === 'meta') return ok_(meta_());
  // LINE webhook 走 doPost；其餘 doGet 只回健康檢查
  return json_({ ok: true, service: 'UG repair backend', time: new Date().toISOString() });
}

function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      try { body = JSON.parse(e.postData.contents); } catch (err) { body = {}; }
    }
    // LINE webhook（擷取 groupId / userId）
    if (body && body.events) { return handleWebhook_(body); }

    var action = body.action || '';
    switch (action) {
      case 'meta':           return ok_(meta_());
      case 'create':         requireToken_(body); return ok_(createRepair_(body));
      case 'submitStatus':   requireToken_(body); return ok_(submitStatus_(body));
      // 補件：門市端用信件／我的案件帶的代碼讀取與送出；管理端要求、取消
      case 'suppGet':        requireToken_(body); return ok_(suppGet_(body));
      case 'suppSubmit':     requireToken_(body); return ok_(suppSubmit_(body));
      case 'requestSupp':    requireAdmin_(body); return ok_(requestSupp_(body));
      case 'cancelSupp':     requireAdmin_(body); return ok_(cancelSupp_(body));
      case 'listMine':       requireToken_(body); return ok_({ list: listMine_(body.store) });
      case 'getAttachments': requireAdmin_(body); return ok_({ attachments: getAttachments_(body.repairId) });   // 照片／影片僅管理端可讀（門市端不提供，避免外流）
      // 管理 / 督導端
      case 'adminList':      requireAdmin_(body); return ok_({ list: adminList_() });
      case 'update':         requireAdmin_(body); return ok_(updateRepair_(body));
      case 'delete':         requireAdmin_(body); return ok_(deleteRepair_(body.id));
      case 'repush':         requireAdmin_(body); return ok_(repush_(body));
      case 'saveConfig':     requireAdmin_(body); return ok_(saveConfig_(body));
      case 'syncStores':     requireSync_(body);  return ok_(syncStoresFromMaster_(body));  // 從門店資料表同步門市／督導
      case 'getEmails':      requireAdmin_(body); return ok_({ emails: supervisorEmails_() });
      case 'saveEmails':     requireAdmin_(body); return ok_(saveEmails_(body));
      case 'getUnitEmails':  requireAdmin_(body); return ok_({ emails: unitEmails_() });
      case 'saveUnitEmails': requireAdmin_(body); return ok_(saveUnitEmails_(body));
      case 'getStoreEmails': requireAdmin_(body); return ok_({ emails: storeInfo_('STORE_EMAILS') });   // 門市 → 加盟主 Email
      case 'saveStoreEmails':requireAdmin_(body); return ok_(saveStoreEmails_(body));
      case 'saveLine':       requireAdmin_(body); return ok_(saveLine_(body));
      case 'getLine':        requireAdmin_(body); return ok_(getLine_());
      case 'pushTest':       requireAdmin_(body); return ok_(pushTest_(body));
      case 'capturedIds':    requireAdmin_(body); return ok_({ ids: capturedIds_() });
      // 督導 LINE 綁定（推播時 @ 督導）
      case 'supLineList':    requireAdmin_(body); return ok_(supLineList_());
      case 'supLineBind':    requireAdmin_(body); return ok_(supLineBind_(body));
      case 'supLineUnbind':  requireAdmin_(body); return ok_(supLineUnbind_(body));
      case 'supLineIds':     requireAdmin_(body); return ok_({ ids: supLineIds_() });   // 物料異常系統連動用（需管理金鑰）
      default: return err_('unknown action: ' + action);
    }
  } catch (ex) {
    return err_(ex && ex.message ? ex.message : String(ex));
  }
}

// ─────────────────────── 驗證 ───────────────────────
function requireToken_(body) {
  var t = prop_('API_TOKEN') || CONFIG.API_TOKEN;
  if (!body || body.token !== t) throw new Error('unauthorized');
}
// syncStores 專用：管理金鑰或門市端 token 皆可（另外兩套系統連動時用 token）
function requireSync_(body) {
  var key = prop_('ADMIN_KEY') || CONFIG.ADMIN_KEY;
  var t = prop_('API_TOKEN') || CONFIG.API_TOKEN;
  if (body && (String(body.adminKey || '') === String(key) || body.token === t)) return;
  throw new Error('unauthorized');
}
function requireAdmin_(body) {
  // 無密碼登入：以連結金鑰(adminKey) 當管理通行碼（前端從 ?m= 自動帶上）
  var key = prop_('ADMIN_KEY') || CONFIG.ADMIN_KEY;
  if (!body || String(body.adminKey || '') !== String(key)) throw new Error('admin auth failed');
}

// ─────────────────────── meta（前端下拉資料）───────────────────────
function meta_() {
  var z = zonesConfig_();
  var zones = Object.keys(z).map(function (zone) {
    return { zone: zone, items: z[zone].map(function (t) { return t[0]; }) };
  });
  return {
    stores: Object.keys(directory_()).sort(),
    directory: directory_(),
    supervisors: uniq_(Object.keys(directory_()).map(function (s) { return directory_()[s]; })),
    equipment: equipmentList_(),     // 扁平去重（直接選項目／設備篩選）
    zones: zones,                    // [{zone, items:[...]}]（先選分區再選項目）
    itemMeta: itemMeta_(),           // {項目:{unit, need}}（自動帶單位 + 是否強制設備編號）
    units: DEFAULT_UNITS,
    statuses: STATUS.concat([STATUS_SUPP]),
    regions: storeRegions_(),          // {門市:區域}（來源＝門店資料表，設定頁可手動改）
    regionOrder: regionOrder_(),       // 區域顯示順序（門市下拉分組用）
    phones: storeInfo_('STORE_PHONES'),// {門市:門市電話}（登記時自動帶入）
    addrs: storeInfo_('STORE_ADDRS'),  // {門市:門市地址}（登記／通知顯示）
    opens: storeInfo_('STORE_OPENS'),  // {門市:開幕日}（案件資訊顯示）
    syncAt: prop_('STORE_SYNC_AT') || ''
  };
}
function directory_() {
  var raw = prop_('STORE_DIRECTORY');
  if (raw) { try { var o = JSON.parse(raw); if (o && Object.keys(o).length) return o; } catch (e) {} }
  return DEFAULT_DIRECTORY;
}
// 門市 → 電話／地址（Script Properties: STORE_PHONES / STORE_ADDRS，來源＝門店資料表）
function storeInfo_(key) {
  var raw = prop_(key);
  if (raw) { try { var o = JSON.parse(raw); if (o && typeof o === 'object') return o; } catch (e) {} }
  return {};
}
// 查某門市的電話／地址（比對忽略「店」字尾）
function infoOf_(key, store) {
  var map = storeInfo_(key);
  if (map[store]) return map[store];
  var n = normStore_(store);
  var hit = Object.keys(map).filter(function (k) { return normStore_(k) === n; })[0];
  return hit ? map[hit] : '';
}
// 門市 → 區域（Script Properties: STORE_REGIONS；來源＝門店資料表，設定頁可手動調整）
function storeRegions_() {
  var raw = prop_('STORE_REGIONS');
  if (raw) { try { var o = JSON.parse(raw); if (o && typeof o === 'object') return o; } catch (e) {} }
  return {};
}
// 區域顯示順序（存 REGION_ORDER；沒有就依門市對照出現順序推）
function regionOrder_() {
  var raw = prop_('REGION_ORDER');
  if (raw) { try { var a = JSON.parse(raw); if (Array.isArray(a) && a.length) return a; } catch (e) {} }
  var reg = storeRegions_(), seen = {}, out = [];
  Object.keys(directory_()).forEach(function (k) {
    var r = reg[k] || '';
    if (r && !seen[r]) { seen[r] = 1; out.push(r); }
  });
  return out;
}
function zonesConfig_() {
  var raw = prop_('ZONES_CONFIG');
  if (raw) { try { var o = JSON.parse(raw); if (o && Object.keys(o).length) return o; } catch (e) {} }
  return DEFAULT_ZONES;
}
function itemMeta_() {
  var z = zonesConfig_(), m = {};
  Object.keys(z).forEach(function (zone) {
    z[zone].forEach(function (t) { if (!m[t[0]]) m[t[0]] = { unit: t[1] || '', need: !!t[2] }; });
  });
  return m;
}
function equipmentList_() {
  var z = zonesConfig_(), seen = {}, out = [];
  Object.keys(z).forEach(function (zone) {
    z[zone].forEach(function (t) { if (!seen[t[0]]) { seen[t[0]] = 1; out.push(t[0]); } });
  });
  return out;
}

// ─────────────────────── 門市登記 ───────────────────────
function createRepair_(body) {
  var store = String(body.store || '').trim();
  if (!store) throw new Error('門市必填');
  var item = String(body.equipment || '').trim();
  if (!item) throw new Error('報修項目必填');
  var contact = String(body.contact || '').trim();
  var phone = String(body.phone || '').trim();
  if (!contact) throw new Error('門市聯絡人必填');
  if (!phone) throw new Error('聯絡電話必填');
  if (!body.description) throw new Error('問題描述必填');
  if (!body.attachments || !body.attachments.length) throw new Error('請至少上傳 1 張照片或 1 段影片');

  var im = itemMeta_()[item];
  var equipNo = String(body.equipNo || '').trim();
  if (im && im.need && !equipNo) throw new Error('「' + item + '」需填寫設備編號');
  // 報修單位：由項目自動帶入（找不到才用前端傳的）
  var unit = (im && im.unit) || body.handleUnit || '';

  // 防重複：同一次送出（cid）或 10 分鐘內內容完全相同 → 回傳已成立的那一筆，不再新增
  var cache = CacheService.getScriptCache();
  var cid = submitCid_(body.cid);
  var dupKey = 'dup_' + md5_([store, item, equipNo, body.description].join('|'));
  var prior = priorSubmit_(cache, cid, dupKey);
  if (prior) return prior;
  // 同門市 10 秒內僅能送一筆（避免連點）
  var rlKey = 'rl_' + store;
  if (cache.get(rlKey)) throw new Error('送太快了，請 10 秒後再送出');

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);   // 序列化建立，避免同時送出造成重複
  var sh, supervisor, now, id, hist, row;
  try {
    var prior2 = priorSubmit_(cache, cid, dupKey);   // 等鎖期間，前一次送出可能剛完成
    if (prior2) return prior2;
    row = appendRepairRow_(body, store, item, unit, equipNo, contact, phone);
    id = row.id; supervisor = row.supervisor;
    rememberSubmit_(cache, cid, dupKey, { res: { id: id, supervisor: supervisor } });   // 案件已成立 → 先記下來
    try { cache.put(rlKey, '1', 10); } catch (e) {}
  } finally { lock.releaseLock(); }
  return finishRepair_(body, row, cache, cid, dupKey);
}
// 寫入一列新案件（只做這件事，確保「成立」與否很明確）
function appendRepairRow_(body, store, item, unit, equipNo, contact, phone) {
  var sh = repairSheet_();
  var supervisor = directory_()[store] || body.supervisor || '';
  var now = new Date();
  var id = genId_(store, now);
  var hist = [{ at: now.toISOString(), by: '門市', from: '', to: STATUS[0], note: '門市登記' }];

  var row = {
    id: id, createdAt: now.toISOString(), store: store, supervisor: supervisor,
    occurDate: body.occurDate || ymd_(now), equipment: item,
    description: body.description, status: STATUS[0],
    handleUnit: unit, progressNote: '', repairConfirm: '',
    closeDate: '', supervisorConfirm: '', robertNote: '',
    statusHistory: JSON.stringify(hist), updatedAt: now.toISOString(),
    zone: String(body.zone || '').trim(), equipNo: equipNo,
    contact: contact, phone: phone, supp: ''
  };
  sh.appendRow(REPAIR_HEADERS.map(function (h) { return row[h]; }));
  return row;
}
// 案件成立後的附件與通知：任何一步失敗都不影響「案件已成立」，一律回傳成功並帶回各步結果
function finishRepair_(body, row, cache, cid, dupKey) {
  var id = row.id, supervisor = row.supervisor;
  // 附件（照片/影片）→ 上傳 Drive，分照片網址與影片連結
  var media = { photoUrls: [], videoLinks: [] }, attachErr = '';
  try { media = saveAttachments_(id, body.attachments); } catch (e) { attachErr = String(e && e.message || e); }

  // 新案 → 推播群組（照片進圖片訊息、影片以連結附在文字）
  var pushCode = 0;
  try { pushCode = pushLineForStore_(supervisor, { text: lineText_('new', row, '', STATUS[0]), flex: flexNew_(row) }, media.photoUrls, media.videoLinks); } catch (e) { pushCode = 0; }

  // 2026-12-17：新案不再寄信給相關單位與督導（總部人員看 LINE 群組即可），Email 只寄門市
  var unitRes = { unitEmailed: false };

  // 新案 → 受理信寄門市，讓門市留有案號可追蹤
  var rcRes = { fzEmailed: false };
  try { rcRes = franchiseeEmailNotify_(row, true); } catch (e) { rcRes = { fzEmailed: false, fzReason: String(e) }; }

  var res = { id: id, supervisor: supervisor, pushCode: pushCode, attachErr: attachErr,
           unitEmailed: unitRes.unitEmailed, unitTo: unitRes.unitTo || '', unitReason: unitRes.unitReason || '',
           fzEmailed: rcRes.fzEmailed, fzTo: rcRes.fzTo || '', fzCc: rcRes.fzCc || '', fzReason: rcRes.fzReason || '' };
  rememberSubmit_(cache, cid, dupKey, { res: res, done: true });
  return res;
}
// ─────────────────────── 防重複送出 ───────────────────────
function submitCid_(v) { return String(v || '').replace(/[^\w-]/g, '').slice(0, 64); }
function md5_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(s), Utilities.Charset.UTF_8)
    .map(function (b) { var x = ((b + 256) % 256).toString(16); return x.length < 2 ? '0' + x : x; }).join('');
}
function rememberSubmit_(cache, cid, dupKey, val) {
  var v = JSON.stringify(val);
  try { if (cid) cache.put('idem_' + cid, v, 21600); } catch (e) {}   // 同一次送出：6 小時內重送都認得
  try { cache.put(dupKey, v, 600); } catch (e) {}                      // 內容完全相同：10 分鐘內視為重複
}
function priorSubmit_(cache, cid, dupKey) {
  var v = null;
  try { v = JSON.parse((cid && cache.get('idem_' + cid)) || cache.get(dupKey) || 'null'); } catch (e) { v = null; }
  if (!v || !v.res || !v.res.id) return null;
  var out = {}; for (var k in v.res) out[k] = v.res[k];
  out.duplicate = true; out.pending = !v.done;
  return out;
}
// 門市端送出後連線中斷時，用 cid 查「這一筆到底有沒有成立」
function submitStatus_(body) {
  var cid = submitCid_(body.cid), v = null;
  try { v = JSON.parse((cid && CacheService.getScriptCache().get('idem_' + cid)) || 'null'); } catch (e) { v = null; }
  if (!v || !v.res || !v.res.id) return { found: false };
  var out = { found: true }; for (var k in v.res) out[k] = v.res[k];
  out.pending = !v.done;
  return out;
}

// ─────────────────────── 更新（狀態/進度）───────────────────────
function updateRepair_(body) {
  var id = body.id;
  if (!id) throw new Error('缺少 id');
  var sh = repairSheet_();
  var data = sh.getDataRange().getValues();
  var hidx = data[0];
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]) === String(id)) {
      var obj = rowToObj_(hidx, data[r]);
      var oldStatus = obj.status;
      var oldUnit = String(obj.handleUnit || '');
      var oldProgress = String(obj.progressNote || '');
      var oldRepair = String(obj.repairConfirm || '');
      var newStatus = body.status != null ? String(body.status) : oldStatus;
      // 「待補件」不能用一般儲存直接切入（要走「要求門市補件」才會寄信給門市）
      if (newStatus === STATUS_SUPP && oldStatus !== STATUS_SUPP) newStatus = oldStatus;

      // 手動調整「相關單位」（且有變動）→ 自動把狀態帶成「更換負責單位」→ 觸發群組通知
      var unitChanged = (body.handleUnit != null && String(body.handleUnit) !== oldUnit && String(body.handleUnit) !== '');
      if (unitChanged) newStatus = STATUS_UNIT;

      // 套用可編輯欄位
      if (body.status != null || unitChanged) setCell_(sh, r, 'status', newStatus);
      if (body.handleUnit != null)        setCell_(sh, r, 'handleUnit', body.handleUnit);
      if (body.progressNote != null)      setCell_(sh, r, 'progressNote', body.progressNote);
      if (body.repairConfirm != null)     setCell_(sh, r, 'repairConfirm', body.repairConfirm);
      if (body.supervisorConfirm != null) setCell_(sh, r, 'supervisorConfirm', body.supervisorConfirm);
      if (body.robertNote != null)        setCell_(sh, r, 'robertNote', body.robertNote);
      // 管理端直接把「待補件」改成其他狀態 → 補件要求作廢（門市手上的補件連結失效）
      if (oldStatus === STATUS_SUPP && newStatus !== STATUS_SUPP) setCell_(sh, r, 'supp', '');

      var now = new Date();
      // 結案自動補結案日
      if (newStatus === STATUS_CLOSED && !obj.closeDate) setCell_(sh, r, 'closeDate', ymd_(now));
      setCell_(sh, r, 'updatedAt', now.toISOString());

      // 狀態歷程
      var statusChanged = (newStatus !== oldStatus);
      if (statusChanged) {
        var hist = [];
        try { hist = JSON.parse(obj.statusHistory || '[]'); } catch (e) { hist = []; }
        hist.push({ at: now.toISOString(), by: body.actor || '管理', from: oldStatus, to: newStatus, note: body.progressNote || '' });
        setCell_(sh, r, 'statusHistory', JSON.stringify(hist));
      }

      // 本次「處理進度／說明」「修繕部門處理確認」有新增或變更的內容（LINE 與 Email 共用）
      var changes = [];
      if (body.progressNote != null && String(body.progressNote) !== oldProgress && String(body.progressNote).trim())
        changes.push(['處理進度 / 說明', String(body.progressNote)]);
      if (body.repairConfirm != null && String(body.repairConfirm) !== oldRepair && String(body.repairConfirm).trim())
        changes.push(['修繕部門處理確認', String(body.repairConfirm)]);

      // 物件帶入本次更新後的內容（推播／寄信用）
      obj.status = newStatus;
      obj.handleUnit = body.handleUnit != null ? body.handleUnit : obj.handleUnit;
      obj.progressNote = body.progressNote != null ? body.progressNote : obj.progressNote;
      obj.repairConfirm = body.repairConfirm != null ? body.repairConfirm : obj.repairConfirm;
      if (newStatus === STATUS_CLOSED && !obj.closeDate) obj.closeDate = ymd_(now);

      // 本次異動清單（LINE 與門市信共用）：狀態、負責單位、處理進度、修繕確認
      var allChg = (statusChanged ? [['狀態變更', oldStatus + ' → ' + newStatus]] : [])
        .concat(unitChanged ? [['負責單位', (oldUnit || '（未指定）') + ' → ' + obj.handleUnit]] : [])
        .concat(changes);

      // Email：2026-12-17 起只寄門市（督導與相關單位看 LINE 群組）。狀態或負責單位有變更才寄。
      var fzRes = null;
      if (statusChanged || unitChanged) {
        obj._chg = allChg;
        try { fzRes = franchiseeEmailNotify_(obj); } catch (e) { fzRes = { fzEmailed: false, fzReason: String(e) }; }
      }

      // LINE 推播：有任何異動就推一則，內容聚焦「本次更新」
      var pushed = false;
      if (allChg.length) {
        var kind = !statusChanged ? (unitChanged ? 'unit' : 'progress')
                 : newStatus === STATUS_DISCUSS ? 'discuss'
                 : newStatus === STATUS_CLOSED ? 'closed'
                 : newStatus === STATUS_UNIT ? 'unit' : 'status';
        try { pushed = pushLineForStore_(obj.supervisor, lineUpd_(LINE_HEAD_[kind], obj, allChg, fzRes)) === 200; } catch (e) { pushed = false; }
      }
      fzRes = fzRes || { fzEmailed: false };
      return { id: id, status: newStatus, notified: pushed, lineTried: allChg.length > 0,
               fzEmailed: fzRes.fzEmailed, fzTo: fzRes.fzTo || '', fzReason: fzRes.fzReason || '' };
    }
  }
  throw new Error('找不到案件 ' + id);
}

// ─────────────────────── 重新推播 ───────────────────────
// 不改狀態、不寫歷程，把該案件依目前內容重發一次群組通知（含照片/影片）
function repush_(body) {
  var id = body.id;
  if (!id) throw new Error('缺少 id');
  var sh = repairSheet_();
  var data = sh.getDataRange().getValues();
  var h = data[0];
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]) === String(id)) {
      var obj = rowToObj_(h, data[r]);
      var photoUrls = [], videoLinks = [];
      getAttachments_(id).forEach(function (a) {
        var u = String(a.dataUrl || '');
        if (u.indexOf('http') !== 0) return; // base64 備援存檔無法用於推播
        if (a.kind === 'video') videoLinks.push(u); else photoUrls.push(u);
      });
      var code = pushLineForStore_(obj.supervisor, '🔔 重新推播\n' + lineText_('new', obj, '', obj.status), photoUrls, videoLinks);
      if (code === 0)   throw new Error('尚未設定 LINE_TOKEN，無法推播');
      if (code !== 200) throw new Error('LINE 回應 HTTP ' + code + '（401=token失效、400=群組ID錯誤或機器人不在群組、429=當月訊息額度用完）');
      return { id: id, code: code };
    }
  }
  throw new Error('找不到案件 ' + id);
}

// ─────────────────────── 讀取 ───────────────────────
function adminList_() {
  var sh = repairSheet_();
  var data = sh.getDataRange().getValues();
  var h = data[0]; var out = [];
  for (var r = 1; r < data.length; r++) out.push(rowToObj_(h, data[r]));
  var pc = attachmentCount_();
  out.forEach(function (c) { c.photoCount = pc[c.id] || 0; });
  return out.reverse();
}
// repairId → 照片張數（清單只回張數，圖片本體點進去才用 getAttachments 載，清單才不會慢）
function attachmentCount_() {
  var sh = attSheet_();
  var data = sh.getDataRange().getValues();
  if (data.length < 2) return {};
  var h = data[0], ri = h.indexOf('repairId');
  var m = {};
  for (var r = 1; r < data.length; r++) {
    var id = String(data[r][ri]); if (!id) continue;
    m[id] = (m[id] || 0) + 1;
  }
  return m;
}
// 刪除案件（含附件列與 Drive 圖檔）
function deleteRepair_(id) {
  if (!id) throw new Error('缺少 id');
  var sh = repairSheet_();
  var data = sh.getDataRange().getValues();
  for (var r = data.length - 1; r >= 1; r--) {
    if (String(data[r][0]) === String(id)) { sh.deleteRow(r + 1); break; }
  }
  var ash = attSheet_();
  var ad = ash.getDataRange().getValues();
  if (ad.length >= 2) {
    var h = ad[0], ri = h.indexOf('repairId'), ui = h.indexOf('dataUrl');
    for (var k = ad.length - 1; k >= 1; k--) {
      if (String(ad[k][ri]) === String(id)) {
        try { var fid = driveId_(ad[k][ui]); if (fid) DriveApp.getFileById(fid).setTrashed(true); } catch (e) {}
        ash.deleteRow(k + 1);
      }
    }
  }
  return { deleted: id };
}
function driveId_(url) { var m = /[?&]id=([^&]+)/.exec(String(url || '')); return m ? m[1] : ''; }
// 門市端「我的案件」：只回傳該門市的案件，且拿掉內部欄位（Robert 備註）；照片／影片不提供，只給數量
function listMine_(store) {
  return adminList_().filter(function (x) { return x.store === store; }).map(function (x) {
    var o = {}; for (var k in x) if (k !== 'robertNote' && k !== 'supp') o[k] = x[k];
    // 待補件中的案件：帶出總部要補什麼＋補件代碼，門市可直接從「我的案件」進補件頁
    if (x.status === STATUS_SUPP) {
      var s = safeJson_(x.supp, null);
      if (s && s.token) o.suppReq = { items: s.items || [], note: s.note || '', at: s.at || '', token: s.token };
    }
    return o;
  });
}

// ─────────────────────── 補件（總部要求門市補照片／說明）───────────────────────
function findRepair_(id) {
  if (!id) throw new Error('缺少 id');
  var sh = repairSheet_();
  var data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][0]) === String(id)) return { sh: sh, r: r, obj: rowToObj_(data[0], data[r]) };
  }
  throw new Error('找不到案件 ' + id);
}
function pushHist_(f, by, from, to, note) {
  var hist = safeJson_(f.obj.statusHistory, []);
  hist.push({ at: new Date().toISOString(), by: by, from: from, to: to, note: note || '' });
  setCell_(f.sh, f.r, 'statusHistory', JSON.stringify(hist));
  setCell_(f.sh, f.r, 'updatedAt', new Date().toISOString());
}
function suppLink_(o, token) {
  var base = prop_('STORE_SITE_URL') || 'https://johney8590-svg.github.io/ug-repair-web/';
  return base + '?supp=' + encodeURIComponent(o.id) + '&t=' + encodeURIComponent(token);
}
// 管理端：要求門市補件（可重複呼叫＝修改並重寄）
function requestSupp_(body) {
  var items = (body.items || []).map(String).filter(function (x) { return x; });
  var note = String(body.note || '').trim();
  if (!items.length && !note) throw new Error('請勾選需補的資料或填寫說明');
  var f = findRepair_(body.id), o = f.obj;
  if (o.status === STATUS_CLOSED) throw new Error('已結案的案件不能要求補件');
  var old = safeJson_(o.supp, null);
  var prev = o.status === STATUS_SUPP ? ((old && old.prevStatus) || '處理中') : o.status;
  var supp = { items: items, note: note, at: new Date().toISOString(), by: String(body.actor || '管理'),
               token: Utilities.getUuid().replace(/-/g, '').slice(0, 20), prevStatus: prev, remindAt: '', remindCount: 0 };
  setCell_(f.sh, f.r, 'supp', JSON.stringify(supp));
  setCell_(f.sh, f.r, 'status', STATUS_SUPP);
  pushHist_(f, supp.by, o.status, STATUS_SUPP, '要求補件：' + items.join('、') + (note ? '｜' + note : ''));
  var from = o.status; o.status = STATUS_SUPP;
  var mail; try { mail = suppMail_(o, supp, false); } catch (e) { mail = { emailed: false, reason: String(e && e.message || e) }; }
  var code = 0;
  try { code = pushLineForStore_(o.supervisor, lineUpd_('📎 要求門市補件', o,
    [['狀態變更', from + ' → ' + STATUS_SUPP], ['需補資料', items.join('、') || '-']].concat(note ? [['總部說明', note]] : []),
    { fzEmailed: mail.emailed, fzReason: mail.reason, fzCc: mail.cc })); } catch (e) {}
  return { id: o.id, status: STATUS_SUPP, emailed: mail.emailed, to: mail.to || '', cc: mail.cc || '', reason: mail.reason || '', notified: code === 200 };
}
// 管理端：取消補件要求 → 回到原本的狀態
function cancelSupp_(body) {
  var f = findRepair_(body.id), o = f.obj;
  if (o.status !== STATUS_SUPP) throw new Error('此案件目前不是待補件');
  var supp = safeJson_(o.supp, null) || {};
  var back = supp.prevStatus || '處理中';
  setCell_(f.sh, f.r, 'status', back);
  setCell_(f.sh, f.r, 'supp', '');
  pushHist_(f, String(body.actor || '管理'), STATUS_SUPP, back, '取消補件要求');
  o.status = back;
  o._chg = [['狀態變更', STATUS_SUPP + ' → ' + back + '（總部已取消補件要求，不需要再補件）']];
  // 2026-12-17：取消補件不寄 Email，只推播 LINE 群組
  var fz = { fzEmailed: false };
  var code = 0;
  try { code = pushLineForStore_(o.supervisor, lineUpd_('↩️ 取消補件要求', o, [['狀態變更', STATUS_SUPP + ' → ' + back + '（不需要再補件）']], null)); } catch (e) {}
  return { id: o.id, status: back, notified: code === 200, fzEmailed: fz.fzEmailed, fzTo: fz.fzTo || '', fzCc: fz.fzCc || '', fzReason: fz.fzReason || '' };
}
function suppCheck_(body) {
  var f = findRepair_(body.id), supp = safeJson_(f.obj.supp, null);
  if (f.obj.status !== STATUS_SUPP || !supp || !supp.token || String(body.t || '') !== String(supp.token))
    throw new Error('此補件連結已失效（可能已經補過，或總部已取消補件要求）');
  f.supp = supp; return f;
}
// 門市端：讀取補件要求（只給補件需要的欄位）
function suppGet_(body) {
  var f = suppCheck_(body), o = f.obj;
  return { id: o.id, store: o.store, equipment: o.equipment, description: o.description,
           items: f.supp.items || [], note: f.supp.note || '', at: f.supp.at || '' };
}
// 門市端：送出補件（照片／影片＋說明）→ 回到原狀態並通知總部
function suppSubmit_(body) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  var f, o, supp, back, text, n;
  try {
    f = suppCheck_(body); o = f.obj; supp = f.supp;
    var atts = body.attachments || [];
    text = String(body.note || '').trim(); n = atts.length;
    if (!n && !text) throw new Error('請至少上傳 1 個檔案或填寫說明');
    back = (!supp.prevStatus || supp.prevStatus === STATUS[0]) ? '處理中' : supp.prevStatus;   // 原本還沒開始處理的 → 補完視為處理中
    setCell_(f.sh, f.r, 'status', back);
    setCell_(f.sh, f.r, 'supp', JSON.stringify({ items: supp.items, note: supp.note, at: supp.at, prevStatus: supp.prevStatus,
      repliedAt: new Date().toISOString(), reply: text, files: n }));   // 代碼移除＝連結失效，避免重複補件
    pushHist_(f, '門市', STATUS_SUPP, back, '門市已補件' + (text ? '：' + text : '') + (n ? '（附件 ' + n + ' 個）' : ''));
  } finally { lock.releaseLock(); }
  // 案件狀態已更新；以下附件與通知失敗都不影響「補件已送出」
  var media = { photoUrls: [], videoLinks: [] }, attachErr = '';
  try { media = saveAttachments_(o.id, body.attachments); } catch (e) { attachErr = String(e && e.message || e); }
  o.status = back;
  // Email：只寄門市（補件完成的確認，含「我的案件」連結）；督導與負責單位看 LINE 群組
  o._chg = [['門市補件內容', (text || '（未填說明）') + (n ? '｜附件 ' + n + ' 個' : '')], ['狀態變更', STATUS_SUPP + ' → ' + back]];
  var fz = { fzEmailed: false }; try { fz = franchiseeEmailNotify_(o, 'supp'); } catch (e) { fz = { fzEmailed: false, fzReason: String(e && e.message || e) }; }
  var code = 0;
  try { code = pushLineForStore_(o.supervisor, lineUpd_('📎 門市已補件', o, o._chg, fz), media.photoUrls, media.videoLinks); } catch (e) {}
  return { id: o.id, status: back, notified: code === 200, fzEmailed: fz.fzEmailed, fzTo: fz.fzTo || '', fzCc: fz.fzCc || '', fzReason: fz.fzReason || '', attachErr: attachErr };
}
// 補件通知信（門市，副本督導）；isRemind＝催辦
function suppMail_(o, supp, isRemind) {
  var to = storeMailOf_(o.store), cc = String(emailFor_(o.supervisor) || '').trim();   // 補件：寄門市、副本督導（方便督導追蹤）
  if (!to) return { emailed: false, reason: '門店資料表找不到「' + o.store + '」的門市Email' };
  var link = suppLink_(o, supp.token), items = (supp.items || []).join('、') || '-';
  var rows = [['案號', o.id], ['門市', o.store], ['報修項目', o.equipment], ['問題描述', o.description || '-'], ['需補資料', items], ['總部說明', supp.note || '-']];
  var lead = isRemind ? '以下修繕案件仍待補件，補齊後才能繼續處理，請盡速完成：' : '總部在處理以下修繕案件時，需要門市補充資料，請點下方按鈕上傳：';
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>'); }
  var h = '<div style="font-family:sans-serif;font-size:14px;line-height:1.7;color:#2c2c2c"><p>' + esc(greet_(o)) + '：</p><p>' + esc(lead) + '</p><table style="border-collapse:collapse">';
  rows.forEach(function (r) { h += rowHtml_(r, r[0] === '需補資料' || r[0] === '總部說明', esc); });
  h += '</table><p style="margin-top:18px"><a href="' + link + '" style="display:inline-block;background:#2D5016;color:#fff;padding:11px 22px;border-radius:8px;text-decoration:none;font-weight:700">前往補件</a></p>';
  h += '<p style="font-size:12px;color:#888">按鈕無法點擊時，請複製此網址到瀏覽器開啟：<br>' + esc(link) + '</p>';
  h += '<p style="color:#999;font-size:12px;margin-top:16px">（本信由 UG 門市修繕進度系統自動發送，請勿直接回覆）</p></div>';
  var text = greet_(o) + '：\n\n' + lead + '\n\n' + rows.map(function (r) { return r[0] + '：' + r[1]; }).join('\n') + '\n\n前往補件：' + link;
  var opt = { to: to, subject: (isRemind ? '【UG修繕｜催辦補件】' : '【UG修繕｜需補件】') + o.store + '｜' + o.equipment, body: text, htmlBody: h };
  if (cc && cc.toLowerCase() !== to.toLowerCase()) opt.cc = cc;
  MailApp.sendEmail(opt);
  return { emailed: true, to: to, cc: opt.cc || '' };
}
// 每日催辦（2026-12-17 改版）：只推播 LINE 群組、不寄 Email。待補件超過 3 天未補 → 催一次，之後每 3 天再催，
// 直到門市補件完成或總部取消補件。由每日排程 dailySuppReminder 執行；同一群組當天到期的案件合併成一則。
var SUPP_REMIND_DAYS = 3;
function suppRemind_() {
  var sh = repairSheet_(), data = sh.getDataRange().getValues(), DAY = 24 * 3600 * 1000, now = Date.now();
  var gap = SUPP_REMIND_DAYS * DAY - 3 * 3600 * 1000, cfg = lineCfg_(), byTo = {}, n = 0;
  for (var r = 1; r < data.length; r++) {
    var o = rowToObj_(data[0], data[r]);
    if (o.status !== STATUS_SUPP) continue;
    var s = safeJson_(o.supp, null);
    if (!s || !s.token) continue;
    if (now - new Date(s.remindAt || s.at).getTime() < gap) continue;
    var to = (cfg.groups && cfg.groups[o.supervisor]) || cfg.fallback || '';
    (byTo[to] = byTo[to] || []).push({ r: r, o: o, s: s, n: (s.remindCount || 0) + 1,
      days: Math.max(SUPP_REMIND_DAYS, Math.round((now - new Date(s.at).getTime()) / DAY)) });
  }
  Object.keys(byTo).forEach(function (to) {
    var due = byTo[to];
    var L = ['⏰ 補件催辦｜' + due.length + ' 件超過 ' + SUPP_REMIND_DAYS + ' 天未補', LINE_BAR_];
    due.forEach(function (d) {
      L.push('▶ ' + d.o.store + '｜' + d.o.equipment + '（' + d.o.id + '）');
      L.push('　需補：' + ((d.s.items || []).join('、') || '見總部說明') + '｜已等 ' + d.days + ' 天｜第 ' + d.n + ' 次催辦｜督導：' + (d.o.supervisor || '-'));
    });
    L.push(LINE_BAR_);
    L.push('請督導協助提醒門市補件（門市可從「我的案件」按「前往補件」上傳）。');
    if (cfg.link) L.push('查看：' + cfg.link);
    var head = '⏰ 補件催辦｜' + due.length + ' 件超過 ' + SUPP_REMIND_DAYS + ' 天未補';
    var flex = flexCard_({ head: '⏰ 補件催辦', title: due.length + ' 件超過 ' + SUPP_REMIND_DAYS + ' 天未補',
      blocks: due.slice(0, 12).map(function (d) { return { title: d.o.store + '｜' + d.o.equipment,
        main: '需補：' + ((d.s.items || []).join('、') || '見總部說明'), sub: '已等 ' + d.days + ' 天｜第 ' + d.n + ' 次催辦｜督導：' + (d.o.supervisor || '-') + '｜' + d.o.id }; }),
      note: { ok: false, text: (due.length > 12 ? '（另有 ' + (due.length - 12) + ' 件未列出）' : '') + '請督導協助提醒門市補件' }, link: cfg.link, linkLabel: '查看案件' });
    var at = null; try { at = to ? mentionMsg_(due.map(function (d) { return d.o.supervisor; }), head) : null; } catch (e) { at = null; }
    var fm = flexMsg_(head, flex), tm = { type: 'text', text: L.join('\n') };
    var code = pushVariants_(cfg.token, to, (at ? [{ tag: '@+flex', msgs: [at, fm] }] : []).concat([{ tag: 'flex', msgs: [fm] }], at ? [{ tag: '@+text', msgs: [at, tm] }] : [], [{ tag: 'text', msgs: [tm] }])).code;
    recordPush_(code, to, '補件催辦');
    if (code !== 200) return;   // 沒推成功就不記錄，隔天會再試
    due.forEach(function (d) {
      d.s.remindAt = new Date().toISOString(); d.s.remindCount = d.n;
      setCell_(sh, d.r, 'supp', JSON.stringify(d.s)); n++;
    });
  });
  return n;
}
// 每日排程進入點（只做補件催辦，不動門市同步）。在 Apps Script「觸發條件」設定每天執行一次。
function dailySuppReminder() {
  var n = 0;
  try { n = suppRemind_(); Logger.log('補件催辦：LINE 推播 ' + n + ' 件'); } catch (e) { Logger.log('補件催辦失敗：' + e); }
  return n;
}

// ─────────────────────── 附件（存 Drive 公開圖）───────────────────────
function saveAttachments_(repairId, atts) {
  var out = { photoUrls: [], videoLinks: [] };
  if (!atts || !atts.length) return out;
  var sh = attSheet_();
  var now = new Date().toISOString();
  atts.slice(0, 5).forEach(function (a, i) {
    var up = null;
    try { up = uploadToDrive_(a.dataUrl, repairId + '-' + (i + 1)); } catch (e) { up = null; }
    var isVideo = (a.kind === 'video') || (String(a.mime || '').indexOf('video') === 0) || (up && up.isVideo);
    var kind = isVideo ? 'video' : 'photo';
    var stored;
    if (up) {
      if (isVideo) {
        stored = 'https://drive.google.com/file/d/' + up.id + '/view'; // 影片：Drive 觀看連結（可播放）
        out.videoLinks.push(stored);
      } else {
        stored = 'https://drive.google.com/thumbnail?id=' + up.id + '&sz=w2048'; // 照片：縮圖網址（img / LINE 圖片訊息）
        out.photoUrls.push(stored);
      }
    } else {
      stored = a.dataUrl || ''; // 上傳失敗退回存 base64
    }
    sh.appendRow([Utilities.getUuid(), repairId, kind, a.mime || '', stored, now]);
  });
  return out;
}
function uploadToDrive_(dataUrl, name) {
  var m = /^data:([^;]+);base64,([\s\S]*)$/.exec(dataUrl || '');
  if (!m) return null;
  var mime = m[1] || 'application/octet-stream';
  var f = photoFolder_().createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), mime, name));
  f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return { id: f.getId(), mime: mime, isVideo: mime.indexOf('video') === 0 };
}
function photoFolder_() {
  var id = prop_('PHOTO_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  var fo = DriveApp.createFolder('UG修繕照片');
  setProp_('PHOTO_FOLDER_ID', fo.getId());
  return fo;
}
function getAttachments_(repairId) {
  var sh = attSheet_();
  var data = sh.getDataRange().getValues();
  var h = data[0]; var out = [];
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][1]) === String(repairId)) out.push(rowToObj_(h, data[r]));
  }
  return out;
}

// ─────────────────────── LINE 推播 ───────────────────────
function lineCfg_() {
  return {
    token: prop_('LINE_TOKEN') || '',
    groups: safeJson_(prop_('LINE_GROUPS'), {}),    // { 督導:'groupId', ... }（單一群組模式下為空物件）
    fallback: prop_('LINE_DEFAULT_TO') || '',
    link: prop_('LINE_LINK') || ''
  };
}
// 回傳 LINE API 的 HTTP 狀態碼（0=token 未設定），並把每次結果記到 LAST_PUSH 方便除錯
// text 可以是純文字，或 { text, flex }（有 flex 就先送卡片；LINE 回非 200 時自動改送純文字）
function pushLineForStore_(supervisor, text, imageUrls, videoLinks) {
  var flex = null;
  if (text && typeof text === 'object') { flex = text.flex || null; text = String(text.text || ''); }
  var cfg = lineCfg_();
  var to = (cfg.groups && cfg.groups[supervisor]) || cfg.fallback || '';
  if (!cfg.token) { recordPush_(0, to, 'LINE_TOKEN 未設定'); return 0; }
  // 影片以連結附在文字訊息（LINE 直接播 Drive 影片不穩，改給可點擊觀看連結）
  if (videoLinks && videoLinks.length) {
    text += '\n' + videoLinks.map(function (u) { return '🎥 影片：' + u; }).join('\n');
  }
  // LINE 單次最多 5 則訊息：1 文字（或卡片，有影片時再加 1 則影片連結）+ 圖片
  var imgs = (imageUrls || []).map(function (u) { return { type: 'image', originalContentUrl: u, previewImageUrl: u }; });
  // 該督導已綁定 LINE → 先送一則 @ 他的文字，再接卡片（@ 只能放在文字訊息、且只在群組有效）
  var tl = String(text || '').split('\n'), hl = tl[0] + (tl[0].indexOf('｜') < 0 && tl[1] ? '｜' + tl[1].replace(/^門市：/, '').replace(/（督導：.*$/, '') : '');   // @ 那一則帶「事件｜門市」
  var at = null; try { at = to ? mentionMsg_([supervisor], hl) : null; } catch (e) { at = null; }
  var plain = [{ type: 'text', text: text }], variants = [];
  if (flex) {
    var head = [flexMsg_(text, flex)];
    if (videoLinks && videoLinks.length) head.push({ type: 'text', text: videoLinks.map(function (u) { return '🎥 影片：' + u; }).join('\n') });
    if (at) variants.push({ tag: '@+flex', msgs: [at].concat(head, imgs) });
    variants.push({ tag: 'flex', msgs: head.concat(imgs) });
  }
  if (at) variants.push({ tag: '@+text', msgs: [at].concat(plain, imgs) });
  variants.push({ tag: 'text', msgs: plain.concat(imgs.slice(0, 4)) });
  var r = pushVariants_(cfg.token, to, variants);
  recordPush_(r.code, to, r.used);
  return r.code;
}
function recordPush_(code, to, note) {
  try {
    setProp_('LAST_PUSH', JSON.stringify({ at: new Date().toISOString(), code: code, to: to || '(broadcast)', note: note || '' }));
  } catch (e) {}
}
function pushLine_(token, to, text) {
  return pushMessages_(token, to, [{ type: 'text', text: text }]);
}
function pushMessages_(token, to, messages) {
  if (!token) return 0;
  var url = to ? 'https://api.line.me/v2/bot/message/push'
               : 'https://api.line.me/v2/bot/message/broadcast';
  var payload = to ? { to: to, messages: messages } : { messages: messages };
  var res = UrlFetchApp.fetch(url, {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify(payload), muteHttpExceptions: true
  });
  return res.getResponseCode();
}
// ===== LINE Flex Message（卡片式訊息）=====
// 卡片結構：彩色標題列（事件＋門市／品項）→ 黃底「本次更新」區塊（粗體紅字）→ 背景資訊 → 寄信結果 → 按鈕。
// Flex 格式若被 LINE 拒收（非 200），發送端會自動改用純文字重送，所以不會漏通知。
function flexStr_(s, n) { s = String(s == null ? '' : s).replace(/\s+$/, ''); if (!s) s = '-'; return s.length > n ? s.slice(0, n) + '…' : s; }
function flexColor_(head) {
  head = String(head || '');
  if (head.indexOf('催辦') >= 0) return '#D84315';                                        // 補件催辦：橘紅（逾期要追）
  if (head.indexOf('補件') >= 0) return '#B26A00';                                        // 補件相關：琥珀
  if (head.indexOf('待討論') >= 0 || head.indexOf('無法') >= 0) return '#AD1457';         // 卡關需決策：桃紅
  if (head.indexOf('已結案') >= 0 || head.indexOf('已處理') >= 0) return '#2E7D32';       // 完成：綠（只有完成用綠）
  if (head.indexOf('更換負責單位') >= 0 || head.indexOf('處理方式變更') >= 0) return '#6A1B9A';   // 處理方向改變：紫
  if (head.indexOf('🆕') >= 0 || head.indexOf('新修繕') >= 0) return '#1565C0';           // 新登記／新案件：藍
  return '#455A64';                                                                       // 例行狀態／進度更新：灰藍
}
// opt：{ head, title, changes:[[欄位,內容]], info:[[欄位,內容]], note:{ok,text}, link, linkLabel, chgTitle }
function flexCard_(opt) {
  var body = [];
  if (opt.changes && opt.changes.length) {
    var box = [{ type: 'text', text: opt.chgTitle || '★ 本次更新', size: 'xs', weight: 'bold', color: '#8A5A00' }];
    opt.changes.slice(0, 8).forEach(function (r) {
      box.push({ type: 'box', layout: 'vertical', margin: 'sm', contents: [
        { type: 'text', text: flexStr_(r[0], 40), size: 'xs', color: '#8A5A00' },
        { type: 'text', text: flexStr_(r[1], 500), size: 'md', weight: 'bold', color: '#B21F2D', wrap: true }
      ] });
    });
    body.push({ type: 'box', layout: 'vertical', backgroundColor: '#FFF4CC', cornerRadius: 'md', paddingAll: 'md', contents: box });
  }
  (opt.blocks || []).forEach(function (b, i) {
    if (i || body.length) body.push({ type: 'separator', margin: 'md' });
    body.push({ type: 'box', layout: 'vertical', margin: 'md', contents: [
      { type: 'text', text: flexStr_(b.title, 80), size: 'sm', weight: 'bold', color: '#2C2C2C', wrap: true },
      { type: 'text', text: flexStr_(b.main, 200), size: 'sm', weight: 'bold', color: '#B21F2D', wrap: true },
      { type: 'text', text: flexStr_(b.sub, 200), size: 'xs', color: '#888888', wrap: true }
    ] });
  });
  if (opt.info && opt.info.length) {
    if (body.length) body.push({ type: 'separator', margin: 'md' });
    opt.info.forEach(function (r, i) {
      body.push({ type: 'box', layout: 'baseline', spacing: 'sm', margin: i ? 'sm' : 'md', contents: [
        { type: 'text', text: flexStr_(r[0], 20), size: 'sm', color: '#888888', flex: 2 },
        { type: 'text', text: flexStr_(r[1], 300), size: 'sm', color: '#2C2C2C', wrap: true, flex: 5 }
      ] });
    });
  }
  if (opt.note && opt.note.text) body.push({ type: 'text', text: flexStr_(opt.note.text, 200), size: 'sm', margin: 'md', wrap: true, weight: 'bold', color: opt.note.ok ? '#2D5016' : '#B21F2D' });
  if (!body.length) body.push({ type: 'text', text: '-', size: 'sm' });
  var bubble = { type: 'bubble',
    header: { type: 'box', layout: 'vertical', backgroundColor: flexColor_(opt.head), paddingAll: 'lg', contents: [
      { type: 'text', text: flexStr_(opt.head, 60), size: 'sm', weight: 'bold', color: '#FFFFFF', wrap: true },
      { type: 'text', text: flexStr_(opt.title, 120), size: 'lg', weight: 'bold', color: '#FFFFFF', wrap: true, margin: 'xs' }
    ] },
    body: { type: 'box', layout: 'vertical', paddingAll: 'lg', contents: body } };
  if (opt.sub) bubble.header.contents.push({ type: 'text', text: flexStr_(opt.sub, 60), size: 'xs', color: '#FFFFFF', margin: 'sm' });   // 標題列第三行：督導
  if (opt.link && /^https:\/\/\S+$/.test(String(opt.link)) && String(opt.link).length <= 1000)
    bubble.footer = { type: 'box', layout: 'vertical', contents: [
      { type: 'button', style: 'primary', height: 'sm', color: '#2D5016', action: { type: 'uri', label: flexStr_(opt.linkLabel || '查看案件', 20), uri: String(opt.link) } } ] };
  return bubble;
}
function flexMsg_(alt, bubble) { return { type: 'flex', altText: flexStr_(alt, 380), contents: bubble }; }
// ── LINE 異動通知（聚焦版）──
// 第 1 行＝事件｜門市｜設備（手機通知預覽就看得到）；分隔線中間只放「本次更新」；下方才是少量背景資訊。
var LINE_HEAD_ = { discuss: '⚠️ 待討論／無法修繕', closed: '✅ 已結案', unit: '🔁 更換負責單位', progress: '📝 處理進度更新', status: '🔧 狀態更新' };
var LINE_BAR_ = '━━━━━━━━━━';
function lineUpd_(head, o, chg, mailRes) {
  var cfg = lineCfg_(), hit = {};
  var L = [head + '｜' + o.store + '｜' + o.equipment, LINE_BAR_];
  (chg || []).forEach(function (r) {
    hit[r[0]] = 1;
    L.push('▶ ' + String(r[0]).replace('狀態變更', '狀態').replace('處理進度 / 說明', '處理進度').replace('修繕部門處理確認', '修繕確認') + '：' + truncate_(r[1], 500));
  });
  L.push(LINE_BAR_);
  L.push('問題：' + truncate_(o.description, 60));
  if (o.progressNote && !hit['處理進度 / 說明']) L.push('目前進度：' + truncate_(o.progressNote, 60));
  L.push('督導：' + (o.supervisor || '-') + '｜負責：' + (o.handleUnit || '-'));
  L.push('案號：' + o.id);
  if (mailRes) L.push(mailRes.fzEmailed ? '✉️ 已 Email 通知門市' + (mailRes.fzCc ? '（副本督導）' : '') : '⚠️ 門市通知信未寄出：' + truncate_(mailRes.fzReason || '原因不明', 80));
  if (cfg.link) L.push('查看：' + cfg.link);
  var info = [['問題', truncate_(o.description, 60)]];
  if (o.progressNote && !hit['處理進度 / 說明']) info.push(['目前進度', truncate_(o.progressNote, 60)]);
  info.push(['督導', o.supervisor || '-'], ['負責單位', o.handleUnit || '-'], ['案號', o.id]);
  var flex = flexCard_({ head: head, title: o.store + '｜' + o.equipment, sub: '督導：' + (o.supervisor || '-'),
    changes: (chg || []).map(function (r) { return [String(r[0]).replace('狀態變更', '狀態').replace('處理進度 / 說明', '處理進度').replace('修繕部門處理確認', '修繕確認'), r[1]]; }),
    info: info,
    note: mailRes ? { ok: !!mailRes.fzEmailed, text: mailRes.fzEmailed ? '✉️ 已 Email 通知門市' + (mailRes.fzCc ? '（副本督導）' : '') : '⚠️ 門市通知信未寄出：' + truncate_(mailRes.fzReason || '原因不明', 80) } : null,
    link: cfg.link, linkLabel: '查看案件' });
  return { text: L.join('\n'), flex: flex };   // 推播時優先用卡片，卡片被拒收才改送純文字
}
// 新修繕登記的卡片（文字版仍由 lineText_('new') 產生，作為通知預覽與備援）
function flexNew_(o) {
  var info = [['問題', truncate_(o.description, 200)]];
  if (o.contact || o.phone) info.push(['聯絡', (o.contact || '') + (o.phone ? ' / ' + o.phone : '')]);
  var addr = infoOf_('STORE_ADDRS', o.store); if (addr) info.push(['地址', addr]);
  info.push(['督導', o.supervisor || '-'], ['相關單位', o.handleUnit || '-'], ['案號', o.id]);
  return flexCard_({ head: '🆕 新修繕登記', title: o.store + '｜' + o.equipment, sub: '督導：' + (o.supervisor || '-'), info: info, link: lineCfg_().link, linkLabel: '查看案件' });
}
function lineText_(kind, o, from, to) {
  var cfg = lineCfg_();
  var head = kind === 'new'     ? '🆕 新修繕登記'
           : kind === 'discuss' ? '⚠️ 待討論／無法修繕'
           : kind === 'closed'  ? '✅ 已結案'
           : kind === 'unit'    ? '🔁 更換負責單位'
           : kind === 'progress'? '📝 處理進度更新'
           : '🔧 進度更新';
  var lines = [
    head,
    '門市：' + o.store + '（督導：' + (o.supervisor || '-') + '）',
    '設備：' + o.equipment,
    '問題：' + truncate_(o.description, 60)
  ];
  var isNew = (kind === 'new');   // 只有新案顯示「聯絡」「地址」「相關單位」；後續狀態／進度通知精簡，避免閱讀過雜
  if (isNew && (o.contact || o.phone)) lines.push('聯絡：' + (o.contact || '') + (o.phone ? ' / ' + o.phone : ''));
  var addr = isNew ? infoOf_('STORE_ADDRS', o.store) : '';   // 地址也只在新案顯示
  if (addr) lines.push('地址：' + addr);
  if (kind !== 'new' && kind !== 'progress' && from) lines.push('狀態：' + from + ' → ' + to);
  else lines.push('狀態：' + (o.status || to));
  if (isNew && o.handleUnit) lines.push('相關單位：' + o.handleUnit);
  // 處理進度 / 修繕確認：新案不會有；其餘通知完整帶出（過長才截斷，LINE 單則上限 5000 字）
  if (o.progressNote)  lines.push('處理進度／說明：' + truncate_(o.progressNote, 500));
  if (o.repairConfirm) lines.push('修繕部門確認：' + truncate_(o.repairConfirm, 300));
  if (kind === 'closed' && o.closeDate) lines.push('結案日：' + fmtYmd_(o.closeDate));
  if (cfg.link) lines.push('查看：' + cfg.link);
  return lines.join('\n');
}

// ─────────────────────── LINE 設定 / webhook ───────────────────────
function saveLine_(body) {
  if (body.lineToken != null)   setProp_('LINE_TOKEN', body.lineToken);
  if (body.groups != null)      setProp_('LINE_GROUPS', JSON.stringify(body.groups));
  if (body.fallback != null)    setProp_('LINE_DEFAULT_TO', body.fallback);
  if (body.link != null)        setProp_('LINE_LINK', body.link);
  return { saved: true };
}
function getLine_() {
  var cfg = lineCfg_();
  return { tokenSet: !!cfg.token, groups: cfg.groups, fallback: cfg.fallback, link: cfg.link, lastPush: safeJson_(prop_('LAST_PUSH'), null) };
}
function pushTest_(body) {
  var cfg = lineCfg_();
  if (!cfg.token) throw new Error('尚未設定 LINE_TOKEN');
  var to = body.to || cfg.fallback || '';
  var code = pushLine_(cfg.token, to, body.text || '【測試】UG 修繕進度系統 LINE 推播測試');
  recordPush_(code, to, 'pushTest');
  return { ok: code === 200, code: code, to: to || '(broadcast)' };
}
function handleWebhook_(body) {
  // 督導在群組傳「綁定 自己的名字」→ 記成一筆待確認的綁定申請
  (body.events || []).forEach(function (ev) { try { handleBind_(ev); } catch (e) {} });
  // 擷取群組/個人 ID，方便管理端設定推播對象
  try {
    var caps = safeJson_(prop_('CAPTURED_IDS'), []);
    (body.events || []).forEach(function (ev) {
      var src = ev.source || {};
      var rec = { type: src.type, groupId: src.groupId || '', roomId: src.roomId || '', userId: src.userId || '', at: new Date().toISOString() };
      caps.unshift(rec);
    });
    setProp_('CAPTURED_IDS', JSON.stringify(caps.slice(0, 30)));
  } catch (e) {}
  return json_({ ok: true });
}
function capturedIds_() { return safeJson_(prop_('CAPTURED_IDS'), []); }

// ─────────────────────── 督導 LINE 綁定（推播時 @ 督導）───────────────────────
// 流程：督導在推播群組傳「綁定 自己的名字」→ 系統向 LINE 確認他是群組成員並取得顯示名稱 → 列為待確認申請
//      → 管理人員在設定頁把申請對到督導 → 之後該督導門市的案件推播會 @ 他。
// SUP_LINE_IDS＝{ 督導姓名: { id, display, at } }；SUP_BIND_REQ＝[{ key, id, name, display, at }]（最多 30 筆）
// LINE 使用者 ID 只存在後端，管理畫面只看得到顯示名稱。
function supLineMap_()  { return safeJson_(prop_('SUP_LINE_IDS'), {}); }
function supLineReqs_() { return safeJson_(prop_('SUP_BIND_REQ'), []); }
function supLineIds_() {
  var m = supLineMap_(), out = {};
  Object.keys(m).forEach(function (k) { if (m[k] && m[k].id) out[k] = m[k].id; });
  return out;
}
// 向 LINE 查傳訊者的顯示名稱；查不到（不是該群組成員、或 ID 是假的）回傳 null
function lineMemberName_(token, src) {
  var url = src.groupId ? 'https://api.line.me/v2/bot/group/' + encodeURIComponent(src.groupId) + '/member/' + encodeURIComponent(src.userId)
          : src.roomId  ? 'https://api.line.me/v2/bot/room/' + encodeURIComponent(src.roomId) + '/member/' + encodeURIComponent(src.userId)
          : 'https://api.line.me/v2/bot/profile/' + encodeURIComponent(src.userId);
  var res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  return String(safeJson_(res.getContentText(), {}).displayName || '');
}
function handleBind_(ev) {
  var msg = ev.message || {}, src = ev.source || {};
  if (ev.type !== 'message' || msg.type !== 'text' || !src.userId) return false;
  var mt = /^\s*綁定[\s:：]*(\S.{0,29})\s*$/.exec(String(msg.text || ''));
  if (!mt) return false;
  var cfg = lineCfg_();
  if (!cfg.token) return true;
  var display = lineMemberName_(cfg.token, src);
  if (display === null) return true;                       // LINE 查不到這位成員 → 不受理
  var name = mt[1].replace(/\s+$/, '');
  var reqs = supLineReqs_().filter(function (r) { return r.id !== src.userId; });   // 同一人重傳 → 以最新一筆為準
  reqs.unshift({ key: Utilities.getUuid().replace(/-/g, '').slice(0, 10), id: src.userId, name: name, display: display, at: new Date().toISOString() });
  setProp_('SUP_BIND_REQ', JSON.stringify(reqs.slice(0, 30)));
  if (ev.replyToken) {
    try {
      UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', { method: 'post', contentType: 'application/json',
        headers: { Authorization: 'Bearer ' + cfg.token }, muteHttpExceptions: true,
        payload: JSON.stringify({ replyToken: ev.replyToken, messages: [{ type: 'text', text: '✅ 已收到「' + name + '」的綁定申請，待管理人員確認後生效。' }] }) });
    } catch (e) {}
  }
  return true;
}
function supLineList_() {
  var m = supLineMap_();
  return {
    requests: supLineReqs_().map(function (r) { return { key: r.key, name: r.name, display: r.display, at: r.at }; }),
    bound: Object.keys(m).map(function (k) { return { supervisor: k, display: m[k].display || '', at: m[k].at || '' }; }),
    supervisors: uniq_(Object.keys(directory_()).map(function (s) { return directory_()[s]; }))
  };
}
function supLineBind_(body) {
  var sup = String(body.supervisor || '').trim();
  if (!sup) throw new Error('請選擇督導');
  var reqs = supLineReqs_(), hit = reqs.filter(function (r) { return r.key === String(body.key || ''); })[0];
  if (!hit) throw new Error('找不到這筆綁定申請（可能已處理），請重新整理');
  var m = supLineMap_();
  m[sup] = { id: hit.id, display: hit.display, at: new Date().toISOString() };
  setProp_('SUP_LINE_IDS', JSON.stringify(m));
  setProp_('SUP_BIND_REQ', JSON.stringify(reqs.filter(function (r) { return r.key !== hit.key; })));
  return supLineList_();
}
function supLineUnbind_(body) {
  var m = supLineMap_();
  delete m[String(body.supervisor || '').trim()];
  setProp_('SUP_LINE_IDS', JSON.stringify(m));
  return supLineList_();
}
// @ 督導的文字訊息（textV2）。sups＝督導姓名陣列；沒有任何人綁定時回傳 null
function mentionMsg_(sups, headline) {
  var ids = supLineIds_(), sub = {}, tags = [], seen = {};
  (sups || []).forEach(function (s) {
    var id = ids[s];
    if (!id || seen[id] || tags.length >= 10) return;
    seen[id] = 1; var k = 's' + tags.length;
    sub[k] = { type: 'mention', mentionee: { type: 'user', userId: id } };
    tags.push('{' + k + '}');
  });
  if (!tags.length) return null;
  return { type: 'textV2', text: tags.join(' ') + ' ' + String(headline || '').split('\n')[0].replace(/[{}]/g, '').slice(0, 120), substitution: sub };
}
// 依序嘗試多種訊息組合，直到 LINE 回 200（@＋卡片 → 卡片 → @＋文字 → 文字）
function pushVariants_(token, to, variants) {
  var code = 0, used = '';
  for (var i = 0; i < variants.length; i++) {
    try { code = pushMessages_(token, to, variants[i].msgs.slice(0, 5)); } catch (e) { code = 0; }
    used = variants[i].tag;
    if (code === 200) break;
  }
  return { code: code, used: used };
}

// ─────────────────────── 設定 / 密碼 ───────────────────────
function saveConfig_(body) {
  if (body.directory != null) setProp_('STORE_DIRECTORY', JSON.stringify(body.directory));
  if (body.regions != null) {                       // {門市:區域}（設定頁第三欄）
    var reg = {}, order = [], seen = {};
    Object.keys(body.regions).forEach(function (k) {
      var v = String(body.regions[k] == null ? '' : body.regions[k]).replace(/\s+/g, ' ').trim();
      reg[String(k).trim()] = v;
      if (v && !seen[v]) { seen[v] = 1; order.push(v); }
    });
    setProp_('STORE_REGIONS', JSON.stringify(reg));
    setProp_('REGION_ORDER', JSON.stringify(order));
  }
  if (body.zones != null) setProp_('ZONES_CONFIG', JSON.stringify(body.zones));
  return { saved: true };
}

// ─────────────── 門市／督導主檔（Google 試算表「門店資料表_UG」）───────────────
// 三套系統（修繕進度／文宣申請／門市物料異常回報）都同步自這份試算表；
// 本系統仍可在「設定→門市對照」手動增修，同步時**只新增與更新，永不刪除**手動加的門市。
function masterSheet_() {
  var id  = prop_('MASTER_SHEET_ID')  || CONFIG.MASTER_SHEET_ID;
  var gid = Number(prop_('MASTER_SHEET_GID') || CONFIG.MASTER_SHEET_GID);
  var ss = SpreadsheetApp.openById(id);
  var hit = ss.getSheets().filter(function (sh) { return sh.getSheetId() === gid; })[0];
  return hit || ss.getSheets()[0];
}
// 讀主檔門市清單 → [{name, sup, region}]（同門市直營／加盟兩列只取一筆；標題列自動偵測）
function masterStores_() {
  var values = masterSheet_().getDataRange().getValues();
  var hr = -1, cStore = -1, cSup = -1, cRegion = -1, cPhone = -1, cAddr = -1, cOpen = -1, cMail = -1, cType = -1, cOwner = -1;
  for (var i = 0; i < Math.min(values.length, 12); i++) {
    var row = values[i].map(function (x) { return String(x == null ? '' : x).replace(/\s/g, ''); });
    var si = row.indexOf('門市');
    var pi = row.map(function (x) { return x.indexOf('督導') >= 0; }).indexOf(true);
    if (si >= 0 && pi >= 0) {
      hr = i; cStore = si; cSup = pi; cRegion = row.indexOf('區域');
      // 電話／地址：優先抓「門市電話」「門市店址」
      cPhone = row.indexOf('門市電話');
      if (cPhone < 0) cPhone = row.map(function (x) { return x.indexOf('電話') >= 0; }).indexOf(true);
      cAddr = row.indexOf('門市店址');
      if (cAddr < 0) cAddr = row.map(function (x) { return x.indexOf('店址') >= 0 || x.indexOf('地址') >= 0; }).indexOf(true);
      cOpen = row.indexOf('開幕日');
      // 加盟主 Email：門店資料表的「門市Email」欄（加盟店的店信箱即加盟主收信用）；
      //   若日後另開「加盟主Email」欄則優先用該欄。只取「直營/加盟」＝加盟 的列。
      var isMail = function (x) { return /mail|信箱/i.test(x); };
      cMail = row.map(function (x) { return isMail(x) && x.indexOf('加盟') >= 0; }).indexOf(true);
      if (cMail < 0) cMail = row.indexOf('門市Email');
      if (cMail < 0) cMail = row.map(isMail).indexOf(true);
      cType  = row.map(function (x) { return x.indexOf('直營') >= 0 && x.indexOf('加盟') >= 0; }).indexOf(true);  // 「直營/加盟」
      cOwner = row.indexOf('加盟主');
      break;
    }
  }
  if (hr < 0) throw new Error('門店資料表找不到「門市」與「督導」欄位（請確認分頁 gid）');
  var out = [], idx = {};
  for (var r = hr + 1; r < values.length; r++) {
    var name = String(values[r][cStore] == null ? '' : values[r][cStore]).replace(/\s+/g, ' ').trim();
    if (!name) continue;
    var sup = String(values[r][cSup] == null ? '' : values[r][cSup]).replace(/\s+/g, ' ').trim();
    var region = cRegion >= 0 ? String(values[r][cRegion] == null ? '' : values[r][cRegion]).replace(/\s+/g, ' ').trim() : '';
    var phone = cPhone >= 0 ? String(values[r][cPhone] == null ? '' : values[r][cPhone]).replace(/\s+/g, ' ').trim() : '';
    var addr  = cAddr  >= 0 ? String(values[r][cAddr]  == null ? '' : values[r][cAddr]).replace(/\s+/g, ' ').trim() : '';
    var open  = cOpen  >= 0 ? fmtSheetDate_(values[r][cOpen]) : '';
    var type  = cType  >= 0 ? String(values[r][cType] == null ? '' : values[r][cType]).trim() : '';
    var isFz  = type.indexOf('加盟') >= 0;
    var mail  = (isFz && cMail >= 0) ? String(values[r][cMail] == null ? '' : values[r][cMail]).replace(/\s+/g, '').trim() : '';
    if (mail && mail.indexOf('@') < 0) mail = '';                     // 「--」等空值
    var owner = (isFz && cOwner >= 0) ? String(values[r][cOwner] == null ? '' : values[r][cOwner]).replace(/\s+/g, ' ').trim() : '';
    if (owner === '--' || owner === '-') owner = '';
    var key = normStore_(name);
    if (idx[key]) {
      if (sup && !idx[key].sup) idx[key].sup = sup;
      if (phone && !idx[key].phone) idx[key].phone = phone;
      if (addr && !idx[key].addr) idx[key].addr = addr;
      if (open && !idx[key].open) idx[key].open = open;
      if (type) idx[key].type = isFz ? '加盟' : (idx[key].type || '直營');   // 同店有加盟列 → 以加盟為準
      if (mail)  idx[key].mail  = mail;
      if (owner) idx[key].owner = owner;
      continue;
    }
    var rec = { name: name, sup: sup, region: region, phone: phone, addr: addr, open: open,
                type: type ? (isFz ? '加盟' : '直營') : '', mail: mail, owner: owner };
    idx[key] = rec; out.push(rec);
  }
  if (!out.length) throw new Error('門店資料表沒有讀到任何門市');
  return out;
}
// 主檔的日期欄可能是 Date 物件或文字，統一成 yyyy/MM/dd
function fmtSheetDate_(v) {
  if (v == null || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return Utilities.formatDate(v, 'Asia/Taipei', 'yyyy/MM/dd');
  }
  return String(v).replace(/\s+/g, ' ').trim();
}
// 門市名稱正規化（各系統有的帶「店」字尾、有的沒有，比對時一律去掉）
function normStore_(s) { return String(s == null ? '' : s).trim().replace(/店$/, ''); }
// 從主檔同步門市／督導到 STORE_DIRECTORY（只新增與更新）
function syncStoresFromMaster_(body) {
  var master = masterStores_();
  var dir = directory_(), out = {};
  Object.keys(dir).forEach(function (k) { out[k] = dir[k]; });
  var reg = storeRegions_(), regOut = {}, order = [], seenReg = {};
  Object.keys(reg).forEach(function (k) { regOut[k] = reg[k]; });
  var phoneOut = storeInfo_('STORE_PHONES'), addrOut = storeInfo_('STORE_ADDRS'), openOut = storeInfo_('STORE_OPENS');
  // 加盟主 Email／姓名：加盟店以主檔為準；主檔標為直營的店移除（避免轉直營後還寄給前加盟主）；
  //   主檔沒有的門市保留設定頁手動填的值
  var mailOut = storeInfo_('STORE_EMAILS'), ownerOut = storeInfo_('STORE_OWNERS');
  var idx = {};
  Object.keys(out).forEach(function (k) { idx[normStore_(k)] = k; });
  var added = [], changed = [], moved = [], seen = {};
  master.forEach(function (rec) {
    var key = normStore_(rec.name);
    if (!key) return;
    seen[key] = 1;
    var name = idx[key];
    if (!name) { name = rec.name; idx[key] = name; out[name] = ''; added.push(name); }
    if (rec.sup && out[name] !== rec.sup) { out[name] = rec.sup; changed.push(name + '→' + rec.sup); }
    if (rec.region) {
      if (regOut[name] && regOut[name] !== rec.region) moved.push(name + '：' + regOut[name] + '→' + rec.region);
      regOut[name] = rec.region;
      if (!seenReg[rec.region]) { seenReg[rec.region] = 1; order.push(rec.region); }
    }
    if (rec.phone) phoneOut[name] = rec.phone;
    if (rec.addr)  addrOut[name]  = rec.addr;
    if (rec.open)  openOut[name]  = rec.open;
    if (rec.type === '直營') { delete mailOut[name]; delete ownerOut[name]; }
    else if (rec.type === '加盟') {
      if (rec.mail)  mailOut[name]  = rec.mail;
      if (rec.owner) ownerOut[name] = rec.owner;
    }
  });
  setProp_('STORE_EMAILS', JSON.stringify(mailOut));
  setProp_('STORE_OWNERS', JSON.stringify(ownerOut));
  setProp_('STORE_PHONES', JSON.stringify(phoneOut));
  setProp_('STORE_ADDRS', JSON.stringify(addrOut));
  setProp_('STORE_OPENS', JSON.stringify(openOut));
  setProp_('STORE_REGIONS', JSON.stringify(regOut));
  if (order.length) setProp_('REGION_ORDER', JSON.stringify(order));
  var onlyHere = Object.keys(idx).filter(function (k) { return !seen[k]; }).map(function (k) { return idx[k]; });
  setProp_('STORE_DIRECTORY', JSON.stringify(out));
  setProp_('STORE_SYNC_AT', new Date().toISOString());
  var res = {
    stores: Object.keys(out).length, added: added, supervisorChanged: changed, regionMoved: moved,
    onlyInRepair: onlyHere, at: prop_('STORE_SYNC_AT')
  };
  if (!(body && body.noFanout)) res.peers = fanoutSync_();
  return res;
}
// 同步後通知另外兩套系統也各自去主檔同步一次（失敗不影響本系統）
function fanoutSync_() {
  return PEER_SYSTEMS.map(function (p) {
    try {
      var payload = { action: 'syncStores', noFanout: true };
      Object.keys(p.auth).forEach(function (k) { payload[k] = p.auth[k]; });
      var res = UrlFetchApp.fetch(p.url, {
        method: 'post', contentType: 'application/json',
        payload: JSON.stringify(payload), muteHttpExceptions: true
      });
      var j = JSON.parse(res.getContentText());
      var d = j.data || j;
      return { system: p.name, ok: !!j.ok, stores: d.stores || 0,
               added: (d.added || []).length, changed: (d.supervisorChanged || []).length, error: j.error || '' };
    } catch (e) { return { system: p.name, ok: false, error: String((e && e.message) || e) }; }
  });
}
// 編輯器工具：確認主檔讀得到
function checkMasterSheet() {
  var list = masterStores_();
  Logger.log('主檔門市數：' + list.length);
  Logger.log(JSON.stringify(list.slice(0, 3)));
  return list.length;
}
// 每日自動同步：編輯器左側「觸發條件」新增 → 函式 dailySyncStores、時間驅動、每日
function dailySyncStores() {
  try { Logger.log('門市同步完成：' + JSON.stringify(syncStoresFromMaster_({ noFanout: true }))); }
  catch (e) { Logger.log('門市同步失敗：' + e); }
}

// ─────────────────────── 督導 Email 通知 ───────────────────────
// 內建預設 Email（可由網頁「督導 Email 通知」覆寫，覆寫值存 SUPERVISOR_EMAILS）
var DEFAULT_EMAILS = {
  '林雨慈 Ivory':  'ivorylin@1992sharetea.com',
  '呂韋興 Robert': 'Robertlu@1992sharetea.com',
  '許瑛琪 Lydia':  'lydiahsu@1992sharetea.com',
  '劉靜蓮 Jill':   'jillianliu@1992sharetea.com',
  '劉邦鑫 Benson': 'bensonliu@1992sharetea.com',
  '林凱琳 Liisa':  'liisalin@1992sharetea.com'
};
// 預設值為底，網頁儲存的值覆寫其上
function supervisorEmails_() {
  var out = {}, stored = safeJson_(prop_('SUPERVISOR_EMAILS'), {});
  Object.keys(DEFAULT_EMAILS).forEach(function (k) { out[k] = DEFAULT_EMAILS[k]; });
  Object.keys(stored).forEach(function (k) { if (stored[k]) out[k] = stored[k]; });
  return out;
}
function saveEmails_(body) {
  if (body.emails != null) setProp_('SUPERVISOR_EMAILS', JSON.stringify(body.emails));
  return { saved: true };
}
// 依督導名找 Email（容錯：完整比對不到時，比對中文姓名／英文名）
function emailFor_(supervisor) {
  var map = supervisorEmails_(), s = String(supervisor || '').trim();
  if (map[s]) return map[s];
  var keys = Object.keys(map);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i]; if (!map[k]) continue;
    if (k.indexOf(s) >= 0 || (s && s.indexOf(k) >= 0)) return map[k];
    if (k.split(/\s+/)[0] === s.split(/\s+/)[0] && s) return map[k];  // 中文姓名相同
  }
  return '';
}
// 寄 Email 給該案件督導（處理進度／修繕確認有更新時）
function emailNotify_(o, changes) {
  var email = String(emailFor_(o.supervisor) || '').trim();
  if (!email) return { emailed: false, reason: '督導「' + (o.supervisor || '未指派') + '」未設定 Email' };
  var subject = '【UG修繕｜進度更新】' + o.store + '｜' + o.equipment + '（' + o.status + '）';
  MailApp.sendEmail({ to: email, subject: subject, body: emailBody_(o, changes), htmlBody: emailBodyHtml_(o, changes) });
  return { emailed: true, to: email };
}
// ── 相關單位（部門）Email ──
// 內建預設（可由網頁「單位 Email 通知」覆寫，覆寫值存 UNIT_EMAILS）。多位收件人用逗號分隔。
var DEFAULT_UNIT_EMAILS = {
  '工務': 'raychien@1992sharetea.com, chrislien@1992sharetea.com',
  '採購': 'elenasee@1992sharetea.com',
  '資訊': ''
};
function unitEmails_() {
  var out = {}, stored = safeJson_(prop_('UNIT_EMAILS'), {});
  Object.keys(DEFAULT_UNIT_EMAILS).forEach(function (k) { out[k] = DEFAULT_UNIT_EMAILS[k]; });
  Object.keys(stored).forEach(function (k) { if (stored[k]) out[k] = stored[k]; });
  return out;
}
function saveUnitEmails_(body) {
  if (body.emails != null) setProp_('UNIT_EMAILS', JSON.stringify(body.emails));
  return { saved: true };
}
// 依單位名找 Email（容錯：「工務部」也能對到「工務」）
function unitEmailFor_(unit) {
  var map = unitEmails_(), u = String(unit || '').trim();
  if (map[u]) return map[u];
  var keys = Object.keys(map);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i]; if (!map[k]) continue;
    if (k.indexOf(u) >= 0 || (u && u.indexOf(k) >= 0)) return map[k];
  }
  return '';
}
// 寄 Email 給相關單位（新案件、更換負責單位時）
function unitEmailNotify_(o, headline) {
  var to = String(unitEmailFor_(o.handleUnit) || '').trim();
  if (!to) return { unitEmailed: false, unitReason: '單位「' + (o.handleUnit || '未指定') + '」未設定 Email' };
  var subject = '【UG修繕｜' + headline + '】' + o.store + '｜' + o.equipment + '（' + o.handleUnit + '）';
  var chg = [['通知事由', headline]];
  MailApp.sendEmail({ to: to, subject: subject, body: emailBody_(o, chg), htmlBody: emailBodyHtml_(o, chg) });
  return { unitEmailed: true, unitTo: to };
}
// 該案件在「案件管理」的深連結（點了會自動打開該案件）
function caseLink_(o) {
  var base = prop_('LINE_LINK') || '';
  if (!base) return '';
  return base + (base.indexOf('?') >= 0 ? '&' : '?') + 'case=' + encodeURIComponent(o.id);
}
// ─────────────────────── 信件「本次更新」標示 ───────────────────────
// 置頂黃底框＋粗體紅字；明細表中有變動的列也用黃底粗體，收信的人一眼就看到這次改了什麼
function updBoxHtml_(chg) {
  if (!chg || !chg.length) return '';
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>'); }
  var h = '<div style="background:#FFF4CC;border-left:5px solid #E0A100;padding:10px 14px;margin:12px 0;border-radius:4px">';
  h += '<div style="font-weight:700;color:#8A5A00;margin-bottom:4px">★ 本次更新</div>';
  chg.forEach(function (r) { h += '<div style="font-size:15px"><b>' + esc(r[0]) + '：</b><b style="color:#B21F2D">' + esc(r[1]) + '</b></div>'; });
  return h + '</div>';
}
function updBoxText_(chg) {
  if (!chg || !chg.length) return '';
  return '★★ 本次更新 ★★\n' + chg.map(function (r) { return '▶ 【' + r[0] + '】' + r[1]; }).join('\n') + '\n';
}
// 變更項目 → 明細表要標示的列名
var UPD_ROW_ = { '狀態變更': '目前狀態', '處理進度 / 說明': '處理進度／說明', '修繕部門處理確認': '修繕部門確認', '負責單位': '負責單位', '相關單位': '相關單位' };
function hotRows_(chg) { var m = {}; (chg || []).forEach(function (r) { m[UPD_ROW_[r[0]] || r[0]] = 1; }); return m; }
function rowHtml_(r, on, esc) {
  return '<tr' + (on ? ' style="background:#FFF4CC"' : '') + '><td style="padding:2px 12px 2px ' + (on ? '6px' : '0') + ';color:#6b6b6b;white-space:nowrap;vertical-align:top">' + esc(r[0]) +
    '</td><td style="padding:2px ' + (on ? '6px' : '0') + ' 2px 0' + (on ? ';font-weight:700' : '') + '">' + esc(r[1]) + '</td></tr>';
}
// 純文字版（HTML 不支援時的後備）
function emailBody_(o, changes) {
  var L = [
    '修繕案件有進度更新，內容如下：', '', updBoxText_(changes),
    '案號：' + o.id,
    '門市：' + o.store,
    '督導：' + (o.supervisor || '-'),
    '報修項目：' + o.equipment,
    '設備編號：' + (o.equipNo || '-'),
    '相關單位：' + (o.handleUnit || '-'),
    '聯絡人：' + (o.contact || '-') + '　電話：' + (o.phone || '-'),
    '目前狀態：' + o.status,
    '問題描述：' + (o.description || '-'), ''
  ];
  var link = caseLink_(o);
  if (link) { L.push(''); L.push('開啟此案件：' + link); }
  L.push(''); L.push('（本信由 UG 門市修繕進度系統自動發送）');
  return L.join('\n');
}
// HTML 版（網址／按鈕可直接點）
function emailBodyHtml_(o, changes) {
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  var rows = [
    ['案號', o.id], ['門市', o.store], ['督導', o.supervisor || '-'],
    ['報修項目', o.equipment], ['設備編號', o.equipNo || '-'], ['相關單位', o.handleUnit || '-'],
    ['聯絡', (o.contact || '-') + (o.phone ? '　' + o.phone : '')], ['目前狀態', o.status], ['問題描述', o.description || '-']
  ];
  var h = '<div style="font-family:sans-serif;font-size:14px;line-height:1.7;color:#2c2c2c">';
  var hot = hotRows_(changes);
  h += '<p>修繕案件有更新，內容如下：</p>' + updBoxHtml_(changes) + '<table style="border-collapse:collapse">';
  rows.forEach(function (r) { h += rowHtml_(r, hot[r[0]], esc); });
  h += '</table>';
  var link = caseLink_(o);
  if (link) h += '<p style="margin-top:18px"><a href="' + link + '" style="display:inline-block;background:#2e7d5b;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:600">👉 開啟此案件</a></p>';
  h += '<p style="color:#999;font-size:12px;margin-top:16px">（本信由 UG 門市修繕進度系統自動發送）</p></div>';
  return h;
}
// ─────────────────────── 加盟主 Email 通知 ───────────────────────
// 2026-12 起：案件狀態每次變更都寄信給該門市（直營、加盟都寄），讓門市能追蹤案件。
// 門市信箱＝「門店資料表_UG」的「門市Email」欄（快取 6 小時）；主檔查不到才退回設定頁手動填的 STORE_EMAILS。
function storeMailOf_(store) {
  var cache = CacheService.getScriptCache(), map = null;
  try { map = JSON.parse(cache.get('STORE_MAIL_MASTER') || 'null'); } catch (e) { map = null; }
  if (!map) {
    map = {};
    try {
      var values = masterSheet_().getDataRange().getValues();
      var hr = -1, cStore = -1, cMail = -1;
      for (var i = 0; i < Math.min(values.length, 12); i++) {
        var row = values[i].map(function (x) { return String(x == null ? '' : x).replace(/\s/g, ''); });
        if (row.indexOf('門市') >= 0) {
          hr = i; cStore = row.indexOf('門市'); cMail = row.indexOf('門市Email');
          if (cMail < 0) cMail = row.map(function (x) { return /mail|信箱/i.test(x); }).indexOf(true);
          break;
        }
      }
      if (hr >= 0 && cMail >= 0) {
        for (var r = hr + 1; r < values.length; r++) {
          var n = normStore_(String(values[r][cStore] == null ? '' : values[r][cStore]).replace(/\s+/g, ' '));
          var m = String(values[r][cMail] == null ? '' : values[r][cMail]).replace(/\s+/g, '').trim();
          if (n && m.indexOf('@') > 0) map[n] = m;      // 同店兩列（直營→加盟）以後面的為準
        }
      }
      cache.put('STORE_MAIL_MASTER', JSON.stringify(map), 21600);
    } catch (e) { map = {}; }
  }
  return map[normStore_(String(store || '').replace(/\s+/g, ' '))] || String(infoOf_('STORE_EMAILS', store) || '').trim();
}
// 門市信的開場句（依狀態）
function storeMailLead_(o, html, isNew) {
  var b = function (t) { return html ? '<b>' + t + '</b>' : t; };
  if (isNew === 'supp') return '已收到貴門市的補件資料，' + b('總部將繼續處理') + '，內容如下：';
  if (isNew) return '已收到貴門市的修繕登記，' + b('已通知負責單位處理') + '，內容如下：';
  if (o.status === STATUS_CLOSED)  return '貴門市的修繕案件' + b('已完成並結案') + '，內容如下：';
  if (o.status === '處理中')        return '貴門市的修繕案件' + b('已開始處理') + '，內容如下：';
  if (o.status === STATUS_UNIT)    return '貴門市的修繕案件' + b('已轉由「' + (o.handleUnit || '-') + '」負責處理') + '，內容如下：';
  if (o.status === STATUS_DISCUSS) return '貴門市的修繕案件' + b('需進一步討論處理方式') + '，確認後會再通知，內容如下：';
  return '貴門市的修繕案件狀態已更新為' + b('「' + o.status + '」') + '，內容如下：';
}
function saveStoreEmails_(body) {
  if (body.emails != null) {
    var out = {};
    Object.keys(body.emails).forEach(function (k) {
      var v = String(body.emails[k] == null ? '' : body.emails[k]).trim();
      if (String(k).trim() && v) out[String(k).trim()] = v;
    });
    setProp_('STORE_EMAILS', JSON.stringify(out));
  }
  return { saved: true };
}
// isNew=true：門市剛送出的新案（受理信）；isNew='supp'：門市補件完成的確認信；否則為狀態變更通知。
// 2026-12-17：只寄門市（督導與總部人員看 LINE 群組）。只有「要求補件」信副本督導（見 suppMail_）；ccSup 保留備用
function franchiseeEmailNotify_(o, isNew, ccSup) {
  var to = storeMailOf_(o.store);
  var cc = ccSup ? String(emailFor_(o.supervisor) || '').trim() : '';
  if (!to) return { fzEmailed: false, fzReason: '門店資料表找不到「' + o.store + '」的門市Email' };
  var closed = o.status === STATUS_CLOSED;
  var subject = '【UG修繕｜' + (isNew === 'supp' ? '已收到補件' : isNew ? '已受理' : o.status) + '】' + o.store + '｜' + o.equipment;
  var opt = { to: to, subject: subject, body: franchiseeBody_(o, closed, isNew), htmlBody: franchiseeBodyHtml_(o, closed, isNew) };
  if (cc && cc.toLowerCase() !== to.toLowerCase()) opt.cc = cc;
  MailApp.sendEmail(opt);
  return { fzEmailed: true, fzTo: to, fzCc: opt.cc || '' };
}
// 加盟主版信件：只給對外可看的資訊（不含 Robert 備註、督導確認、管理端連結）
function franchiseeRows_(o, closed) {
  var rows = [
    ['案號', o.id], ['門市', o.store], ['報修項目', o.equipment + (o.equipNo ? '（設備編號 ' + o.equipNo + '）' : '')],
    ['問題描述', o.description || '-'], ['目前狀態', o.status], ['負責單位', o.handleUnit || '-'],
    ['處理進度／說明', o.progressNote || '-']
  ];
  if (o.repairConfirm) rows.push(['修繕部門確認', o.repairConfirm]);
  if (closed) rows.push(['結案日', fmtYmd_(o.closeDate) || '-']);
  rows.push(['區域督導', o.supervisor || '-']);
  return rows;
}
function franchiseeBody_(o, closed, isNew) {
  var L = [greet_(o) + '：', '',
    storeMailLead_(o, false, isNew), '', updBoxText_(o._chg)];
  franchiseeRows_(o, closed).forEach(function (r) { L.push(r[0] + '：' + r[1]); });
  L.push(''); L.push('查看案件進度（我的案件）：' + mineLink_(o));
  L.push(''); L.push('如有任何問題，請聯繫區域督導。');
  L.push('（本信由 UG 門市修繕進度系統自動發送，請勿直接回覆）');
  return L.join('\n');
}
function franchiseeBodyHtml_(o, closed, isNew) {
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>'); }
  var h = '<div style="font-family:sans-serif;font-size:14px;line-height:1.7;color:#2c2c2c">';
  var hot = hotRows_(o._chg);
  h += '<p>' + esc(greet_(o)) + '：</p><p>' + storeMailLead_(o, true, isNew) + '</p>' + updBoxHtml_(o._chg);
  h += '<table style="border-collapse:collapse">';
  franchiseeRows_(o, closed).forEach(function (r) { h += rowHtml_(r, hot[r[0]], esc); });
  var link = mineLink_(o);   // 門市端「我的案件」頁（不是管理連結）
  h += '</table><p style="margin-top:18px"><a href="' + link + '" style="display:inline-block;background:#2D5016;color:#fff;padding:11px 22px;border-radius:8px;text-decoration:none;font-weight:700">查看案件進度（我的案件）</a></p>';
  h += '<p style="font-size:12px;color:#888">按鈕無法點擊時，請複製此網址到瀏覽器開啟：<br>' + esc(link) + '</p>';
  h += '<p style="margin-top:14px">如有任何問題，請聯繫區域督導。</p>';
  h += '<p style="color:#999;font-size:12px;margin-top:16px">（本信由 UG 門市修繕進度系統自動發送，請勿直接回覆）</p></div>';
  return h;
}
// 門市端「我的案件」深連結：打開就選好門市、帶入案號（門市前台網址，不含管理金鑰）
function mineLink_(o) {
  var base = prop_('STORE_SITE_URL') || 'https://johney8590-svg.github.io/ug-repair-web/';
  return base + '?tab=mine&store=' + encodeURIComponent(o.store || '') + '&no=' + encodeURIComponent(o.id || '');
}
// 信件稱呼：一律用店名（不用加盟主姓名）
function greet_(o) {
  return o.store + ' 夥伴您好';
}
// 日期欄可能是 ISO 字串或 yyyy-MM-dd，統一顯示 yyyy-MM-dd
function fmtYmd_(v) {
  if (!v) return '';
  var s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  var d = new Date(s);
  return isNaN(d) ? s : ymd_(d);
}

// ─────────────────────── 試算表 / 工具 ───────────────────────
function ss_() {
  var id = prop_('SPREADSHEET_ID');
  if (id) { try { return SpreadsheetApp.openById(id); } catch (e) {} }
  var s = SpreadsheetApp.create(CONFIG.SHEET_NAME);
  setProp_('SPREADSHEET_ID', s.getId());
  return s;
}
function repairSheet_() { return sheetWith_('repairs', REPAIR_HEADERS); }
function attSheet_()    { return sheetWith_('attachments', ATT_HEADERS); }
function sheetWith_(name, headers) {
  var s = ss_(); var sh = s.getSheetByName(name);
  if (!sh) { sh = s.insertSheet(name); sh.appendRow(headers); return sh; }
  if (sh.getLastRow() === 0) { sh.appendRow(headers); return sh; }
  // schema 演進：把缺少的欄位標題補在最後（與 headers 末端新增順序一致，appendRow 才不會錯位）
  var cur = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  var missing = headers.filter(function (h) { return cur.indexOf(h) < 0; });
  if (missing.length) sh.getRange(1, cur.length + 1, 1, missing.length).setValues([missing]);
  return sh;
}
function rowToObj_(headers, row) {
  var o = {};
  for (var i = 0; i < headers.length; i++) {
    var v = row[i];
    if (v instanceof Date) v = v.toISOString();
    o[headers[i]] = v;
  }
  return o;
}
var HEADER_COL_ = null;   // 本次執行的「欄名 → 實際欄位」對照（以試算表第一列為準，避免欄位順序與程式不一致時寫錯欄）
function setCell_(sh, rowIdx, header, val) {
  if (!HEADER_COL_) {
    HEADER_COL_ = {};
    try { sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].forEach(function (h, i) { h = String(h); if (h && !(h in HEADER_COL_)) HEADER_COL_[h] = i; }); } catch (e) {}
  }
  var c = (header in HEADER_COL_) ? HEADER_COL_[header] : REPAIR_HEADERS.indexOf(header); if (c < 0) return;
  sh.getRange(rowIdx + 1, c + 1).setValue(val);
}
function genId_(store, d) {
  var base = 'R' + ymd_(d).replace(/-/g, '') + '-' + Math.floor(Math.random() * 9000 + 1000);
  return base;
}
function ymd_(d) {
  return Utilities.formatDate(d, 'Asia/Taipei', 'yyyy-MM-dd');
}
function truncate_(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }
function uniq_(a) { return a.filter(function (v, i) { return v && a.indexOf(v) === i; }); }
function safeJson_(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function setProp_(k, v) { PropertiesService.getScriptProperties().setProperty(k, v); }

function ok_(obj) { obj = obj || {}; obj.ok = true; return json_(obj); }
function err_(msg) { return json_({ ok: false, error: msg }); }
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ─────────────────────── 編輯器專用：首次授權 ───────────────────────
function setup() {
  // 在編輯器執行一次，建立試算表 + 種子設定 + 觸發授權
  ss_(); repairSheet_(); attSheet_();
  if (!prop_('API_TOKEN')) setProp_('API_TOKEN', CONFIG.API_TOKEN);
  setProp_('ADMIN_KEY', CONFIG.ADMIN_KEY);
  PropertiesService.getScriptProperties().deleteProperty('ADMIN_PASSWORDS'); // 清除舊密碼
  if (!prop_('STORE_DIRECTORY')) setProp_('STORE_DIRECTORY', JSON.stringify(DEFAULT_DIRECTORY));
  PropertiesService.getScriptProperties().deleteProperty('EQUIPMENT_LIST'); // 舊扁平設備清單已改為分區設定 ZONES_CONFIG
  photoFolder_(); // 裸呼叫 DriveApp，逼出 Drive 權限同意畫面（照片上傳用）
  Logger.log('setup done. spreadsheet=' + prop_('SPREADSHEET_ID') + ' photoFolder=' + prop_('PHOTO_FOLDER_ID'));
}
// 若 Drive 權限沒被逼出來，在編輯器執行這個（裸呼叫，勿包 try/catch）
function forceAuthDrive() {
  var fo = photoFolder_();
  var f = fo.createFile(Utilities.newBlob('ok', 'text/plain', 'auth_probe.txt'));
  Logger.log('drive ok, folder=' + fo.getId() + ' probe=' + f.getId());
  f.setTrashed(true);
}
// 強制逼出寄信授權（裸呼叫，勿包 try/catch）→ 在編輯器執行一次
// 會把測試信寄到你在網頁「督導 Email 通知」設定的第一個信箱（先設定再執行本函式）
function forceAuthMail() {
  var emails = supervisorEmails_(), to = '';
  Object.keys(emails).forEach(function (k) { if (!to && emails[k]) to = emails[k]; });
  if (!to) throw new Error('請先到網頁「設定 → 督導 Email 通知」填一個信箱並儲存，再執行本函式');
  MailApp.sendEmail(to, 'UG修繕 Email 授權測試', '收到這封信代表 Email 通知功能已授權完成，可正常使用。');
  Logger.log('test mail sent to ' + to);
}
// 強制逼出對外連線授權（裸呼叫，勿包 try/catch）→ 在編輯器執行
function forceAuthLine() {
  var token = prop_('LINE_TOKEN') || '';
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/info', {
    headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
  });
  Logger.log('HTTP ' + res.getResponseCode() + ' ' + res.getContentText());
}
