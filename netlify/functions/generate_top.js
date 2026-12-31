'use strict';

const fs = require('fs');
const path = require('path');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const qs = require('querystring');

/* ===== 좌표 스케일/원점 ===== */
let PREVIEW_W = 1299;   // 스튜디오 proof W(px)
let PREVIEW_H = 1841;   // 스튜디오 proof H(px)
let UNITS = 'px';       // 'px' | 'pt'  (스튜디오에서 찍은 값이면 'px')
let Y_ORIGIN = 'top';   // 'top' | 'bottom'
let NUDGE_X = 0;        // 전체 보정(pt)
let NUDGE_Y = 0;
let SCALE_X = 1.0;      // 전체 스케일 보정
let SCALE_Y = 1.0;

function applyMeta(meta = {}) {
  // 스튜디오 미리보기 크기
  if (Number(meta.previewW) > 0) PREVIEW_W = Number(meta.previewW);
  if (Number(meta.previewH) > 0) PREVIEW_H = Number(meta.previewH);
  // 좌표 단위/원점
  if (meta.units) UNITS = String(meta.units).toLowerCase();       // 'px' | 'pt'
  if (meta.yOrigin) Y_ORIGIN = String(meta.yOrigin).toLowerCase(); // 'top' | 'bottom'
  // 보정치
  if (meta.nudgeX != null) NUDGE_X = Number(meta.nudgeX) || 0;
  if (meta.nudgeY != null) NUDGE_Y = Number(meta.nudgeY) || 0;
  if (meta.scaleX != null) SCALE_X = Number(meta.scaleX) || 1;
  if (meta.scaleY != null) SCALE_Y = Number(meta.scaleY) || 1;
}

/* ===== 좌표 변환 ===== */
function toPtX(page, x) {
  const w = page.getWidth();
  if (UNITS === 'pt') return x * SCALE_X + NUDGE_X;
  // px → pt
  const sx = (w / PREVIEW_W) * SCALE_X;
  return x * sx + NUDGE_X;
}
function toPtY(page, y) {
  const h = page.getHeight();
  if (UNITS === 'pt') {
    const base = (Y_ORIGIN === 'top') ? (h - y) : y;
    return base * SCALE_Y + NUDGE_Y;
  }
  // px → pt
  const sy = (h / PREVIEW_H) * SCALE_Y;
  const yScaled = y * sy;
  const fromTop = (Y_ORIGIN === 'top');
  return (fromTop ? (h - yScaled) : yScaled) + NUDGE_Y;
}

// ✅ 글자/체크 모두 '베이스라인' 기준으로 렌더 (줄 붙는 현상 방지)
function drawText(p, f, t, x, y, size = 10) {
  p.drawText(String(t ?? ''), { x: toPtX(p, x), y: toPtY(p, y), size, font: f, color: rgb(0,0,0) });
}
function drawCheck(p, x, y, size = 12, char = 'V', font) {
  p.drawText(String(char || 'V'), { x: toPtX(p, x), y: toPtY(p, y), size, font, color: rgb(0,0,0) });
}
function drawLine(p, x1, y1, x2, y2, w = 1) {
  p.drawLine({ start:{ x:toPtX(p,x1), y:toPtY(p,y1) }, end:{ x:toPtX(p,x2), y:toPtY(p,y2) }, thickness:w, color: rgb(0,0,0) });
}

/* ===== WRAP (2줄 자동개행, 말줄임표 없음) ===== */
const WRAP_CONFIG = {
  subscriber_name:          { maxWidth: 320, lineHeight: 22, maxLines: 2 },
  contract_subscriber_name: { maxWidth: 320, lineHeight: 22, maxLines: 2 },
  autopay_holder:           { maxWidth: 320, lineHeight: 22, maxLines: 2 },
  seller_name:              { maxWidth: 260, lineHeight: 18, maxLines: 2 },
  seller_staff_name:        { maxWidth: 260, lineHeight: 18, maxLines: 2 },
  contract_seller_name:     { maxWidth: 260, lineHeight: 18, maxLines: 2 },
  contract_plan_name:       { maxWidth: 360, lineHeight: 18, maxLines: 2 }
};

function widthToPt(page, w) {
  const wpt = page.getWidth();
  if (UNITS === 'pt') return (w * SCALE_X);
  const sx = (wpt / PREVIEW_W) * SCALE_X;
  return w * sx;
}
function heightToPt(page, h) {
  const hpt = page.getHeight();
  if (UNITS === 'pt') return (h * SCALE_Y);
  const sy = (hpt / PREVIEW_H) * SCALE_Y;
  return h * sy;
}

function splitToLinesNoEllipsis(text, font, size, maxWidthPt) {
  const width = t => font.widthOfTextAtSize(t, size);
  const tokens = String(text ?? '').split(/(\s+)/); // keep spaces
  const lines = [];
  let line = '';
  for (const tk of tokens) {
    if (width(line + tk) <= maxWidthPt) {
      line += tk;
    } else {
      if (tk.trim() === '') {
        lines.push(line);
        line = '';
        continue;
      }
      if (width(tk) > maxWidthPt) {
        for (const ch of [...tk]) {
          if (width(line + ch) <= maxWidthPt) {
            line += ch;
          } else {
            lines.push(line);
            line = ch;
          }
        }
      } else {
        lines.push(line);
        line = tk;
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}

function layoutWrappedNoEllipsis(text, font, baseSize, maxWidthPt, maxLines) {
  // 폰트 크기 축소 없이 2줄 래핑만 수행 (지시사항에 따라 단순 처리)
  const lines = splitToLinesNoEllipsis(text, font, baseSize, maxWidthPt);
  if (lines.length > maxLines) return lines.slice(0, maxLines);
  return lines;
}

function drawWrapped2Lines(page, font, text, x, y, size, key) {
  const cfg = WRAP_CONFIG[key];
  if (!cfg) {
    // fallback: single line
    drawText(page, font, text, x, y, size);
    return;
  }
  const ptX = toPtX(page, x);
  const ptY0 = toPtY(page, y);
  const maxWidthPt = widthToPt(page, cfg.maxWidth);
  const lineHeightPt = heightToPt(page, cfg.lineHeight);
  const lines = layoutWrappedNoEllipsis(text, font, size, maxWidthPt, cfg.maxLines || 2);
  for (let i = 0; i < lines.length; i++) {
    const yy = ptY0 - i * lineHeightPt;
    page.drawText(String(lines[i] ?? ''), { x: ptX, y: yy, size, font, color: rgb(0,0,0) });
  }
}



function formatApplyDate(d) {
  const y = d.getFullYear(), m = d.getMonth()+1, dd = String(d.getDate()).padStart(2,'0');
  return `신청일자 ${y}년 ${m}월 ${dd}일`;
}
function firstExisting(list) { for (const p of list) try { if (p && fs.existsSync(p)) return p; } catch {} return null; }

function normalizeAutopay(d) {
  const m = (d.autopay_method || '').toLowerCase();
  if (m === 'card') {
    const yy = (d.card_exp_year || '').toString().slice(-2);
    const mm = (d.card_exp_month || '').toString().padStart(2,'0');
    if (yy && mm) d.autopay_exp = `${yy}/${mm}`;
    ['bank_name','bank_account'].forEach(k=>d[k]='');
  } else if (m === 'bank') {
    ['card_company','card_number','card_exp_year','card_exp_month','card_name'].forEach(k=>d[k]='');
    d.autopay_exp = d.autopay_exp || '';
  }
  if (!d.autopay_org)    d.autopay_org    = (m==='card') ? (d.card_company||'') : (d.bank_name || d.card_company || '');
  if (!d.autopay_number) d.autopay_number = (m==='card') ? (d.card_number||'') : (d.bank_account || d.card_number || '');
  if (!d.autopay_holder) d.autopay_holder = (d.card_name || d.holder || d.autopay_holder || '');
  return d;
}

/* 매핑 포맷 통일: fields/vmap → text/checkbox */
function normalizeMapping(raw) {
  if (!raw) return { meta:{pdf:'template.pdf'}, text:{}, checkbox:{}, lines:[] };
  const out = { meta:{ pdf: (raw.meta?.pdf) || 'template.pdf',
                       units: raw.meta?.units,
                       yOrigin: raw.meta?.yOrigin,
                       previewW: raw.meta?.previewW,
                       previewH: raw.meta?.previewH,
                       nudgeX: raw.meta?.nudgeX, nudgeY: raw.meta?.nudgeY,
                       scaleX: raw.meta?.scaleX, scaleY: raw.meta?.scaleY
                     },
                text:{}, checkbox:{}, lines:[] };

  if (raw.text || raw.checkbox || raw.lines) {
    return { ...out, ...raw, meta:{ ...out.meta, ...(raw.meta||{}) } };
  }

  if (raw.fields) {
    for (const [k,v] of Object.entries(raw.fields)) {
      const key = (v.source && v.source[0]) || k;
      (out.text[key] = out.text[key] || []).push({
        p:+v.page||1, x:+v.x, y:+v.y, size:+v.size||10, font:(v.font || 'malgun')
      });
    }
  }
  if (raw.vmap) {
    for (const [c,s] of Object.entries(raw.vmap)) {
      const comp = c.includes('.') ? c : c.replace(':','.');
      (out.checkbox[comp] = out.checkbox[comp] || []).push({
        p:+s.page||1, x:+s.x, y:+s.y, size:+s.size||12, char:s.char
      });
    }
  }
  if (Array.isArray(raw.lines)) {
    out.lines = raw.lines.map(l => ({
      p:+(l.p||l.page||1), x1:+(l.x1||0), y1:+(l.y1||0), x2:+(l.x2||0), y2:+(l.y2||0), w:+(l.w||1)
    }));
  }
  return out;
}

function parseIncoming(event) {
  const h = event.headers || {};
  const ct = (h['content-type'] || h['Content-Type'] || '').toLowerCase();
  if (event.httpMethod === 'POST') {
    if (!event.body) return {};
    try { return JSON.parse(event.body); } catch {}
    if (ct.includes('application/x-www-form-urlencoded')) {
      const p = qs.parse(event.body);
      if (p.data && typeof p.data === 'string') { try { return JSON.parse(p.data); } catch {} }
      return p;
    }
    const maybe = event.body.trim().replace(/^data=/,'');
    try { return JSON.parse(maybe); } catch { return {}; }
  }
  if (event.httpMethod === 'GET') {
    const q = event.queryStringParameters || {};
    if (q.data && typeof q.data === 'string') { try { return JSON.parse(q.data); } catch {} }
    return q;
  }
  return {};
}



/* ===== 표준안내서 출력: 약정형 8종 + 무약정 할인형 2종 ===== */
const CONTRACT_PLAN_TABLE = {
  "★약정형★ TOP 7GB+1Mbps/17,600원": {
    monthly:"35,750", period:"12개월간 11,000", periodMonths:"12", discount:"평생할인 7,150", basic:"17,600", p03:"33,000", p49:"66,000", p1012:"62,700"
  },
  "★약정형★ TOP 15GB 기본 (밀리의서재)/23,100원": {
    monthly:"44,000", period:"12개월간 11,000", periodMonths:"12", discount:"평생할인 9,900", basic:"23,100", p03:"33,000", p49:"66,000", p1012:"62,700"
  },
  "★약정형★ TOP 100분15GB+3Mbps/26,400원": {
    monthly:"56,100", period:"12개월간 11,000", periodMonths:"12", discount:"평생할인 18,700", basic:"26,400", p03:"33,000", p49:"66,000", p1012:"62,700"
  },
  "★약정형★ TOP 300분15GB+3Mbps/29,700원": {
    monthly:"60,500", period:"12개월간 16,500", periodMonths:"12", discount:"평생할인 14,300", basic:"29,700", p03:"49,500", p49:"99,000", p1012:"94,050"
  },
  "★약정형★ Biz 누구나 U 659/36,300원": {
    monthly:"65,890", period:"12개월간 16,500", periodMonths:"12", discount:"평생할인 13,090", basic:"36,300", p03:"49,500", p49:"99,000", p1012:"94,050"
  },
  "★약정형★ TOP 데이터ON비디오/39,300원": {
    monthly:"69,000", period:"12개월간 16,500", periodMonths:"12", discount:"평생할인 13,200", basic:"39,300", p03:"49,500", p49:"99,000", p1012:"94,050"
  },
  "★약정형★ TOP 5G 심플/45,900원": {
    monthly:"69,000", period:"12개월간 16,500", periodMonths:"12", discount:"평생할인 6,600", basic:"45,900", p03:"49,500", p49:"99,000", p1012:"94,050"
  },
  "★약정형★ TOP 5G 스페셜/52,700원": {
    monthly:"78,000", period:"12개월간 16,500", periodMonths:"12", discount:"평생할인 8,800", basic:"52,700", p03:"49,500", p49:"99,000", p1012:"94,050"
  },
  "★무약정★ TOP 7GB 기본 (밀리의서재)/9,900원": {
    noContract:true, monthly:"22,000", period:"7", periodMonths:"7", discount:"12,100", basic:"9,900", p03:"0", p49:"0", p1012:"0"
  },
  "★무약정★ TOP 11GB 기본 (밀리의서재)/19,800원": {
    noContract:true, monthly:"39,600", period:"7", periodMonths:"7", discount:"19,800", basic:"19,800", p03:"0", p49:"0", p1012:"0"
  }
};
function getContractPlanInfo(plan) {
  const raw = String(plan || '').trim();
  return CONTRACT_PLAN_TABLE[raw] || null;
}
function splitPhone(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length < 10) return { full:d, mid:'', last:'' };
  return { full:d, mid:d.slice(3, -4), last:d.slice(-4) };
}
function extractApplyMonthDay(applyDate) {
  const s = String(applyDate || '');
  const m = s.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/);
  const d = new Date();
  const mm = m ? m[2] : String(d.getMonth()+1);
  const dd = m ? m[3] : String(d.getDate());
  return { month:String(mm).padStart(2,'0'), day:String(dd).padStart(2,'0') };
}
function deriveContractFields(d) {
  const info = getContractPlanInfo(d.plan);
  d.__is_contract_plan = !!info; // 안내서 출력 대상
  d.__is_no_contract_plan = !!info?.noContract;
  if (!info) {
    ['contract_plan_name','contract_monthly_fee','contract_period','contract_period_months','contract_discount','contract_basic_payment','contract_penalty_0_3','contract_penalty_4_9','contract_penalty_10_12','contract_subscriber_name','contract_phone','contract_phone_mid','contract_phone_last','contract_join_month','contract_join_day','contract_seller_name'].forEach(k=>d[k]='');
    return d;
  }
  // 1페이지에 출력되는 실제 선택값과 안내서 상품명을 일치시킨다.
  d.contract_plan_name = String(d.plan ?? '');
  d.contract_monthly_fee = info.monthly;
  // 약정할인(12개월) 영역 값 그대로 출력
  d.contract_period = info.period || '';
  d.contract_period_months = info.periodMonths;
  d.contract_discount = info.discount;
  d.contract_basic_payment = info.basic;
  d.contract_penalty_0_3 = info.p03;
  d.contract_penalty_4_9 = info.p49;
  d.contract_penalty_10_12 = info.p1012;
  d.contract_subscriber_name = d.subscriber_name || '';
  const ph = splitPhone(d.port_number);
  d.contract_phone = ph.full;
  d.contract_phone_mid = ph.mid;
  d.contract_phone_last = ph.last;
  const md = extractApplyMonthDay(d.apply_date);
  d.contract_join_month = md.month;
  d.contract_join_day = md.day;
  d.contract_seller_name = d.seller_staff_name || '';
  return d;
}

// 약정형/무약정 할인형 공통: 2페이지의 선택 요금제 칸에 1페이지와 같은 전체 이름을 표시한다.
function drawStandardPlanName(page, font, value) {
  const t = String(value ?? '');
  const sx = page.getWidth() / 594.96;
  const sy = page.getHeight() / 842.04;
  const maxWidth = 132 * sx;
  let size = 9.5 * sy;
  let lines = splitToLinesNoEllipsis(t, font, size, maxWidth).filter(line => line.trim());
  // 긴 상품명도 두 줄 내에 들어오도록 필요한 경우에만 축소. 생략하지 않는다.
  while (lines.length > 2 && size > 5 * sy) {
    size -= 0.25 * sy;
    lines = splitToLinesNoEllipsis(t, font, size, maxWidth).filter(line => line.trim());
  }
  if (lines.length > 2) {
    size = Math.min(size, maxWidth / Math.max(font.widthOfTextAtSize(t, 1), 0.001));
    lines = [t];
  }
  const baseline = lines.length === 2 ? 239.4 : 244.8;
  lines.forEach((line, i) => {
    const text = line.trim();
    page.drawText(text, { x:95*sx-font.widthOfTextAtSize(text,size)/2,
      y:page.getHeight()-(baseline+i*10.8)*sy, size, font, color:rgb(0,0,0) });
  });
}

// 무약정 할인형은 기존 12개월 약정용 좌표와 섞지 않고 2페이지의 해당 칸만 채운다.
const NO_CONTRACT_SUMMARY_KEYS = new Set([
  'contract_monthly_fee', 'contract_period', 'contract_period_months',
  'contract_discount', 'contract_basic_payment', 'contract_penalty_0_3',
  'contract_penalty_4_9', 'contract_penalty_10_12'
]);
function drawNoContractSummary(page, numericFont, data) {
  // 현재 A4 원본 2페이지의 물리 좌표(pt, 위쪽 원점). 기존 매핑/약정형은 변경하지 않는다.
  const sx = page.getWidth() / 594.96;
  const sy = page.getHeight() / 842.04;
  const center = (value, x, baseline, font, maxSize, maxWidth) => {
    const t = String(value ?? '');
    const size = Math.min(maxSize * sy, maxWidth * sx / Math.max(font.widthOfTextAtSize(t, 1), 0.001));
    page.drawText(t, { x:x*sx-font.widthOfTextAtSize(t,size)/2, y:page.getHeight()-baseline*sy,
      size, font, color:rgb(0,0,0) });
  };
  // 원본 PDF에 인쇄된 12를 숫자 상자 안에서만 가리고 7로 표시.
  page.drawRectangle({ x:316.5*sx, y:page.getHeight()-225.9*sy,
    width:20.7*sx, height:10.0*sy, color:rgb(0.871,0.922,0.969), borderWidth:0 });
  center(data.contract_period_months, 330, 223.9, numericFont, 10, 18);
  center(data.contract_monthly_fee, 221, 244.8, numericFont, 10, 70);
  center(data.contract_discount, 341.5, 244.8, numericFont, 10, 73);
  center(data.contract_basic_payment, 484, 244.8, numericFont, 11, 92);
  center(data.contract_basic_payment, 484, 310.6, numericFont, 11, 92);
  // 휴대폰 지원금 위약금 2칸, 약정형 요금제 위약금 3칸에 각각 0원 표시.
  [380.1, 403.4, 494.3, 517.2, 540.1].forEach(y => center('0', 484, y, numericFont, 11, 92));
}

const hasNonAscii = v => /[^\x00-\x7F]/.test(String(v||''));

/* ===== Netlify Function ===== */
exports.handler = async (event) => {
  // CORS
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode:200, headers:{
      'Access-Control-Allow-Origin':'*',
      'Access-Control-Allow-Headers':'Content-Type',
      'Access-Control-Allow-Methods':'GET, POST, OPTIONS'
    }, body:'' };
  }

  // 빈 GET → 템플릿 바로 보여주기
  const qsParams = event.queryStringParameters || {};
  if (event.httpMethod === 'GET' && Object.keys(qsParams).length === 0) {
    return { statusCode:302, headers:{
      'Location':'/template.pdf',
      'Access-Control-Allow-Origin':'*',
      'Cache-Control':'no-store'
    }, body:'' };
  }

  // 데이터
  const payload = parseIncoming(event);
  const data = { ...(payload.data || payload || {}) };
  if (!data.apply_date) data.apply_date = formatApplyDate(new Date());
  if ((data.prev_carrier || '').toUpperCase() !== 'MVNO') data.mvno_name = '';
  normalizeAutopay(data);
  deriveContractFields(data);

  // 2026.11 1페이지: 양식에 인쇄된 010 및 하이픈과 년/월에 맞춰 출력값만 분리.
  // 기존 입력값과 2페이지 약정형 요금제 계산은 변경하지 않는다.
  const isPort = String(data.join_type || '').toLowerCase() === 'port';
  const portDigits = String(data.port_number || '').replace(/\D/g, '');
  const portParts = portDigits.match(/^010(\d{3,4})(\d{4})$/);
  if (isPort && portDigits && !portParts) {
    return { statusCode:400, headers:{'Access-Control-Allow-Origin':'*'},
      body:'번호이동 전화번호를 010으로 시작하는 휴대전화 번호로 입력해 주세요.' };
  }
  data.port_number_mid = isPort && portParts ? portParts[1] : '';
  data.port_number_last = isPort && portParts ? portParts[2] : '';
  if (!isPort) { data.prev_carrier = ''; data.mvno_name = ''; }
  const exp = String(data.autopay_exp || '').match(/^(\d{2}|\d{4})[\/\s-]+(\d{1,2})$/);
  const isCard = String(data.autopay_method || '').toLowerCase() === 'card';
  data.autopay_exp_yy = isCard && exp ? exp[1].slice(-2) : '';
  data.autopay_exp_mm = isCard && exp ? exp[2].padStart(2, '0') : '';


  // 경로
  const __fn = __dirname;                        // <repo>/netlify/functions
  const repoRoot = path.resolve(__fn, '../../'); // <repo>/
  const mappingPath = path.join(__fn, 'mappings', 'TOP.json');

  // 매핑
  let mapping = { meta:{pdf:'template.pdf'}, text:{}, checkbox:{}, lines:[] };
  try {
    const raw = JSON.parse(fs.readFileSync(mappingPath, 'utf-8')); // JSON 주석 금지
    mapping = normalizeMapping(raw);
  } catch (e) {
    return { statusCode:400, headers:{'Access-Control-Allow-Origin':'*'}, body:`Invalid TOP.json: ${e.message}` };
  }
  applyMeta(mapping.meta || {});

  // 템플릿 & 폰트
  const pdfRel = (mapping.meta && mapping.meta.pdf) || 'template.pdf';
  const pdfPath = firstExisting([
    path.join(repoRoot, pdfRel),
    path.join(__fn, pdfRel),
    path.join(repoRoot, 'template.pdf'),
    path.join(process.cwd(), pdfRel)
  ]);
  if (!pdfPath) {
    return { statusCode:400, headers:{'Access-Control-Allow-Origin':'*'}, body:`Base PDF not found: ${pdfRel}` };
  }
  const baseBytes = fs.readFileSync(pdfPath);

  const malgunPath = firstExisting([
    path.join(repoRoot, 'malgun.ttf'),
    path.join(__fn, 'malgun.ttf'),
    path.join(process.cwd(), 'malgun.ttf')
  ]);

  // 디버그
  if (event.httpMethod === 'GET' && (qsParams.debug === '1')) {
    const st = fs.statSync(pdfPath);
    return {
      statusCode:200,
      headers:{ 'Content-Type':'application/json', 'Access-Control-Allow-Origin':'*' },
      body: JSON.stringify({
        pdfPath, pdfSize:st.size, mappingPath,
        mappingMeta: mapping.meta, malgunPath,
        previewWH:{ PREVIEW_W, PREVIEW_H },
        units: UNITS, yOrigin: Y_ORIGIN,
        nudge:{ nudgeX:NUDGE_X, nudgeY:NUDGE_Y },
        scale:{ scaleX:SCALE_X, scaleY:SCALE_Y }
      })
    };
  }

  // PDF 생성
  const pdfDoc = await PDFDocument.load(baseBytes);
  pdfDoc.registerFontkit(fontkit);
  const helv = await pdfDoc.embedFont(StandardFonts.Helvetica);

  // 일반 요금제는 2페이지(무선서비스 계약 표준안내서)를 제거하여 5페이지 PDF로 생성
  // 약정형 8종 및 신규 무약정 할인형 2종은 2페이지를 유지하여 6페이지 PDF로 생성
  const isContractPlan = !!data.__is_contract_plan;
  if (!isContractPlan && pdfDoc.getPageCount() >= 2) {
    pdfDoc.removePage(1); // 0-index: 원본 2페이지 제거
  }

  // 말굿 필요한지 판단해서 서브셋 임베드
  let useMalgun = false;
  for (const [k, spots] of Object.entries(mapping.text || {})) {
    if (!spots || !spots.length) continue;
    if (hasNonAscii(data[k])) { useMalgun = true; break; }
    if (spots.some(s => (s.font||'').toLowerCase().includes('malgun'))) { useMalgun = true; break; }
  }
  if (!useMalgun && mapping.text?.apply_date && hasNonAscii(data.apply_date)) useMalgun = true;

  let malgun = helv;
  if (useMalgun && malgunPath) {
    try { malgun = await pdfDoc.embedFont(fs.readFileSync(malgunPath), { subset:true }); }
    catch(e) { /* 실패해도 helv 사용 */ }
  }

  // 렌더링
  for (const [key, spots] of Object.entries(mapping.text || {})) {
    const v = data[key];
    (spots||[]).forEach(s => {
      if (!isContractPlan && (s.p||1) === 2) return; // 제거된 2페이지 좌표는 출력 금지
      if ((s.p||1) === 2 && key === 'contract_plan_name') return; // 공통 상품명 렌더링에서 한 번만 출력
      if (data.__is_no_contract_plan && (s.p||1) === 2 && NO_CONTRACT_SUMMARY_KEYS.has(key)) return;
      if ((s.p||1) > pdfDoc.getPageCount()) return;
      const page = pdfDoc.getPage((s.p||1)-1);
      const wantsMalgun = (s.font||'').toLowerCase().includes('malgun');
      const font = (wantsMalgun && malgun) ? malgun : helv;
      if ((s.p||1) === 1 && key === 'plan') {
        // 신규 1페이지의 요금제 칸은 폭이 좁아져 긴 이름만 2줄로 표시.
        const t = String(v ?? '');
        const size = s.size || 10;
        const maxWidth = 160; // PDF pt: 요금제 칸의 실제 사용 가능 폭
        const ptX = toPtX(page, s.x), ptY = toPtY(page, s.y);
        const lines = splitToLinesNoEllipsis(t, font, size, maxWidth);
        if (lines.length === 2) {
          lines.forEach((line, i) => page.drawText(line.trim(), {
            x:ptX, y:ptY + 6 - i * 10, size, font, color:rgb(0,0,0)
          }));
        } else {
          const fitted = Math.min(size, maxWidth / Math.max(font.widthOfTextAtSize(t, 1), 0.001));
          drawText(page, font, t, s.x, s.y, fitted);
        }
      } else if (WRAP_CONFIG[key]) {
        drawWrapped2Lines(page, font, v, s.x, s.y, s.size||10, key);
      } else {
        drawText(page, font, v, s.x, s.y, s.size||10);
      }
    });
  }

  if (isContractPlan && pdfDoc.getPageCount() >= 2) {
    const noticePage = pdfDoc.getPage(1);
    drawStandardPlanName(noticePage, malgun, data.contract_plan_name);
    if (data.__is_no_contract_plan) drawNoContractSummary(noticePage, helv, data);
  }

  for (const [comp, spots] of Object.entries(mapping.checkbox || {})) {
    const [field, expect=''] = comp.includes('.') ? comp.split('.') : comp.split(':');
    const v = data[field];
    const match = (typeof v === 'boolean') ? (v && expect === 'true')
                : (typeof v === 'string')  ? (v.toLowerCase() === String(expect).toLowerCase())
                : (v === expect);
    if (match) (spots||[]).forEach(s => {
      if (!isContractPlan && (s.p||1) === 2) return;
      if ((s.p||1) > pdfDoc.getPageCount()) return;
      const page = pdfDoc.getPage((s.p||1)-1);
      const font = (s.font && s.font.toLowerCase().includes('malgun')) ? malgun : helv;
      drawCheck(page, s.x, s.y, s.size||12, s.char || 'V', font);
    });
  }

  (mapping.lines || []).forEach(s => {
    if (!isContractPlan && (s.p||1) === 2) return;
    if ((s.p||1) > pdfDoc.getPageCount()) return;
    const page = pdfDoc.getPage((s.p||1)-1);
    drawLine(page, s.x1, s.y1, s.x2, s.y2, s.w||1);
  });

  const out = await pdfDoc.save();
  return {
    statusCode:200,
    headers:{
      'Content-Type':'application/pdf',
      'Content-Disposition':'inline; filename="THE_ONE.pdf"',
      'Access-Control-Allow-Origin':'*',
      'Cache-Control':'no-store'
    },
    isBase64Encoded:true,
    body: Buffer.from(out).toString('base64')
  };
};
