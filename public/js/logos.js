/**
 * 高校校徽解析器（离线优先 + 自动降级）
 *
 * 优先级：
 *  1. 队伍显式 logo（DOMjudge 组织 logo 或数据文件自带 URL / data URI）
 *  2. 用户本地自定义校徽目录 data/logos/（通过 /api/logos 动态扫描，可直接放入任意学校 png/svg/webp）
 *  3. 内置开源中国高校校徽包 public/logos/（按中文全称 / 常见简称 / 英文名匹配）
 *  4. 降级方案：沿用原彩色首字圆形徽章（无校徽或图片加载失败时自动无缝回退）
 */
(function () {
  'use strict';

  // 中文全称 / 常见简称 / 英文名 -> 内置校徽文件主名（不含扩展名）
  const ALIAS_GROUPS = [
    ['THU', '清华大学', '清华', 'Tsinghua University', 'Tsinghua'],
    ['PKU', '北京大学', '北大', 'Peking University', 'Peking'],
    ['SJTU', '上海交通大学', '上海交大', '上交', 'Shanghai Jiao Tong University'],
    ['FDU', '复旦大学', '复旦', 'Fudan University', 'Fudan'],
    ['TONGJI', '同济大学', '同济', 'Tongji University', 'Tongji'],
    ['ECNU', '华东师范大学', '华东师大', '华师大', 'East China Normal University'],
    ['ECUST', '华东理工大学', '华东理工', '华理', 'East China University of Science and Technology'],
    ['SHU', '上海大学', '上大', 'Shanghai University'],
    ['DHU', '东华大学', '东华', 'Donghua University'],
    ['USST', '上海理工大学', '上海理工', '上理', 'University of Shanghai for Science and Technology'],
    ['SUFE', '上海财经大学', '上海财大', '上财', 'Shanghai University of Finance and Economics'],
    ['SHOU', '上海海洋大学', '上海海洋', 'Shanghai Ocean University'],
    ['SMU', '上海海事大学', '上海海事', 'Shanghai Maritime University'],
    ['SUES', '上海工程技术大学', '上海工程大', 'Shanghai University of Engineering Science'],
    ['SHANGHAITECH', '上海科技大学', '上科大', 'ShanghaiTech University', 'ShanghaiTech'],
    ['ZJU', '浙江大学', '浙大', 'Zhejiang University'],
    ['NJU', '南京大学', '南大', 'Nanjing University'],
    ['SEU', '东南大学', '东大', 'Southeast University'],
    ['USTC', '中国科学技术大学', '中科大', 'University of Science and Technology of China'],
    ['HDU', '杭州电子科技大学', '杭电', 'Hangzhou Dianzi University'],
    ['ZJUT', '浙江工业大学', '浙工大', 'Zhejiang University of Technology'],
    ['NJUST', '南京理工大学', '南理工', 'Nanjing University of Science and Technology'],
    ['NUAA', '南京航空航天大学', '南航', 'Nanjing University of Aeronautics and Astronautics'],
    ['SU', '苏州大学', '苏大', 'SUDA', 'Soochow University'],
    ['HUST', '华中科技大学', '华科', '华中科大', 'Huazhong University of Science and Technology'],
    ['WHU', '武汉大学', '武大', 'Wuhan University'],
    ['UESTC', '电子科技大学', '成电', '清水河大学', 'University of Electronic Science and Technology of China'],
    ['SCU', '四川大学', '川大', 'Sichuan University'],
    ['SYSU', '中山大学', '中大', 'Sun Yat-sen University'],
    ['SCUT', '华南理工大学', '华工', '华南理工', 'South China University of Technology'],
    ['XJTU', '西安交通大学', '西交', '西安交大', 'Xi\'an Jiaotong University'],
    ['NWPU', '西北工业大学', '西工大', 'Northwestern Polytechnical University'],
    ['XDU', '西安电子科技大学', '西电', 'Xidian University'],
    ['HIT', '哈尔滨工业大学', '哈工大', 'Harbin Institute of Technology'],
    ['BUAA', '北京航空航天大学', '北航', 'Beihang University'],
    ['BUPT', '北京邮电大学', '北邮', 'Beijing University of Posts and Telecommunications'],
    ['BJTU', '北京交通大学', '北交', '北京交大', 'Beijing Jiaotong University'],
    ['RUC', '中国人民大学', '人大', 'Renmin University of China'],
    ['XMU', '厦门大学', '厦大', 'Xiamen University'],
    ['SDU', '山东大学', '山大', 'Shandong University'],
    ['HNU', '湖南大学', '湖大', 'Hunan University'],
    ['WU', '西湖大学', '西湖', 'Westlake University'],
    ['SUSTECH', '南方科技大学', '南科大', 'Southern University of Science and Technology', 'SUSTech'],
    ['SZU', '深圳大学', '深大', 'Shenzhen University'],
    ['CAS', '中国科学院', '中国科学院大学', '国科大', 'UCAS', 'Chinese Academy of Sciences'],
    ['CUHK', '香港中文大学（深圳）', '香港中文大学(深圳)', '港中深', 'CUHK(SZ)', 'CUHK (SZ)']
  ];

  const normKey = (s) => String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[\s·\-_()（）\[\]【】'".,，。]+/g, '');

  const aliasToCode = new Map();
  for (const group of ALIAS_GROUPS) {
    const code = group[0].toLowerCase();
    for (const alias of group) aliasToCode.set(normKey(alias), code);
  }

  let customMap = Object.create(null);   // normKey(stem) -> url
  let builtinMap = Object.create(null);  // normKey(stem) -> url
  let loaded = false;

  async function loadCatalog() {
    if (loaded) return;
    loaded = true;
    try {
      const res = await fetch('/api/logos');
      if (!res.ok) return;
      const json = await res.json();
      const d = (json && json.data) || {};
      const nextCustom = Object.create(null);
      const nextBuiltin = Object.create(null);
      for (const [k, u] of Object.entries(d.custom || {})) nextCustom[normKey(k)] = u;
      for (const [k, u] of Object.entries(d.builtin || {})) nextBuiltin[normKey(k)] = u;
      customMap = nextCustom;
      builtinMap = nextBuiltin;
    } catch (e) { /* 离线/接口不可用时自动降级到首字徽章 */ }
  }

  function lookupIn(map, candidates) {
    for (const raw of candidates) {
      if (!raw) continue;
      const nk = normKey(raw);
      if (nk && map[nk]) return map[nk];
      const code = aliasToCode.get(nk);
      if (code && map[code]) return map[code];
    }
    return null;
  }

  function resolve(team) {
    if (!team) return null;
    if (team.logo && typeof team.logo === 'string') return team.logo;
    const org = String(team.org || '').trim();
    const orgShort = String(team.orgShort || '').trim();
    const candidates = [org, orgShort];
    // 兼容 "学校 - 校区" / "学校（校区）" 写法，提取主校名再试一次
    if (org) {
      const base = org.split(/[\s（(—\-/]/)[0];
      if (base && base !== org) candidates.push(base);
    }
    return lookupIn(customMap, candidates) || lookupIn(builtinMap, candidates) || null;
  }

  /**
   * 渲染徽章内容：优先显示校徽图片，加载失败或无匹配校徽时无缝降级为彩色首字圆形徽章。
   */
  function applyBadge(el, team, fallbackColor, fallbackText) {
    if (!el) return;
    const url = resolve(team);
    el.style.setProperty('--badge', fallbackColor || '#3b4a63');
    el.textContent = '';
    el.classList.remove('has-logo');
    const fb = document.createElement('span');
    fb.className = 'badge-fallback';
    fb.textContent = fallbackText || '?';
    el.appendChild(fb);
    if (!url) return;

    const img = document.createElement('img');
    img.className = 'badge-img';
    img.alt = (team && team.org) ? `${team.org} 校徽` : '校徽';
    img.decoding = 'async';
    img.src = url;
    img.onload = () => { el.classList.add('has-logo'); };
    img.onerror = () => {
      img.remove();
      el.classList.remove('has-logo');
    };
    el.appendChild(img);
    if (img.complete && img.naturalWidth > 0) el.classList.add('has-logo');
  }

  window.RollLogos = { loadCatalog, resolve, applyBadge };
})();
