/* Painéis da equipe Inabaláveis — atualizados em tempo real via Server-Sent Events. */
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const brl = (v) => (v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const brl0 = (v) => (v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  const pct = (v) => `${Math.round((v || 0) * 100)}%`;
  const hora = (iso) => (iso ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }) : '');
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const store = {
    get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignora */ } },
  };
  const PARCELADO = 'Parcelado no campo';
  const PAGAMENTOS = ['Pix', 'Dinheiro', 'Cartão de crédito', 'Cartão de débito', 'Cheque', PARCELADO];
  const DIZIMO = 0.1;
  const dizimoDe = (compra) => Math.round(compra * DIZIMO * 100) / 100;
  const ICO_PAG = { Pix: '⚡', Dinheiro: '💵', 'Cartão de crédito': '💳', 'Cartão de débito': '🏧', Cheque: '🧾', [PARCELADO]: '📅' };
  const opcoesPag = (nome) => PAGAMENTOS.map((p, i) => `<label><input type="radio" name="${nome}" value="${p}" ${i === 0 ? 'checked' : ''}/> <span class="pg-ico">${ICO_PAG[p]}</span> ${p === PARCELADO ? 'Parcelado no campo' : p}</label>`).join('');

  let S = null;
  const ABAS = ['painel', 'colportor', 'relatorio', 'pedidos', 'gestao', 'ranking', 'lideres', 'mapa', 'meta', 'cadastro'];
  const TITULOS = { painel: 'Painel', colportor: 'Colportor', relatorio: 'Relatório diário', pedidos: 'Pedidos', gestao: 'Gestão', ranking: 'Ranking', lideres: 'Líderes', mapa: 'Mapa', meta: 'Meta', cadastro: 'Cadastro' };
  const HASH_INICIAL = location.hash; // guarda o retorno do link de "nova senha" antes de a aba reescrever o endereço
  // Sempre abre no Painel (o colportor, na tela dele). Só o link de aprovação de cadastro (#cadastro) abre direto.
  let aba = location.hash === '#cadastro' ? 'cadastro' : 'painel';
  let colportorId = store.get('colportor', '');
  let modoRanking = 'hoje';
  let filtroSeg = '';
  let vistos = null;                 // ids de vendas já exibidas (para destacar as novas)
  let novas = new Set();
  let ultimoEnvio = null;            // { texto, messageId } para o teste de duplicidade
  let botoesChat = ['minhas vendas', 'produtos', 'ajuda'];
  let mapa = null;
  let marcadores = {};
  let chatCount = -1;

  // ---------- Toasts ----------
  function toast(texto, { acao, onAcao, festa = false, ms = 6000 } = {}) {
    const el = document.createElement('div');
    el.className = `toast${festa ? ' festa' : ''}`;
    el.innerHTML = `<span>${esc(texto)}</span>${acao ? `<button>${esc(acao)}</button>` : ''}`;
    if (acao) el.querySelector('button').onclick = () => { el.remove(); onAcao(); };
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), ms);
  }

  // ---------- API: no Mac fala com o servidor local; na nuvem, com a função do Supabase ----------
  const SB = window.INAB_SUPABASE || null;
  let sb = null;
  async function chamar(url, { method = 'GET', body } = {}) {
    const corpo = method === 'GET' ? undefined : JSON.stringify(body || {});
    if (!SB) return fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: corpo });
    const { data } = await sb.auth.getSession();
    const tk = data.session?.access_token;
    return fetch(`${SB.url}/functions/v1${url}`, {
      method, body: corpo,
      headers: { 'Content-Type': 'application/json', apikey: SB.key, Authorization: `Bearer ${tk || SB.key}` },
    });
  }
  async function post(url, body) {
    const res = await chamar(url, { method: 'POST', body });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.erro || json.erros?.geral || Object.values(json.erros || {})[0] || `Erro ${res.status}`);
    return json;
  }

  // "Mário (Diretor)" — quem lançou a venda na conta do colportor
  const nomeSobrenome = (nome) => { const p = String(nome || '').trim().split(/\s+/).filter(Boolean); return p.length < 2 ? (p[0] || '') : `${p[0]} ${p[p.length - 1]}`; };
  const lancadoPor = (p) => `${nomeSobrenome(p.nome)} (${PERFIS[p.perfil] || 'Líder'})`;

  async function desfazer(id) {
    try {
      const r = await post(`/api/vendas/${id}/desfazer`);
      toast(r.jaDesfeita ? 'Essa venda já estava desfeita.' : `↩️ Venda desfeita: ${r.resumo}`);
    } catch (e) { toast(e.message); }
  }

  // ---------- Tempo real ----------
  function receberEstado(novo) {
    S = novo;
    marcarNovas();
    $('#aoVivo').classList.remove('off');
    $('#aoVivo').classList.add('flash');
    setTimeout(() => $('#aoVivo').classList.remove('flash'), 800);
    $('#aoVivoTxt').textContent = `ao vivo · ${new Date().toLocaleTimeString('pt-BR')}`;
    render();
    document.dispatchEvent(new CustomEvent('inab:estado', { detail: S }));
  }
  function receberAviso(a) {
    if (soColportor() && a?.tipo === 'cadastro') return; // aviso de cadastro é para a liderança
    document.dispatchEvent(new CustomEvent('inab:aviso', { detail: a }));
    toast(a.painel, { festa: true, ms: 9000 });
  }
  function conectar() {
    if (SB) return; // na nuvem, quem conecta é conectarNuvem() depois do login
    const es = new EventSource('/eventos');
    es.addEventListener('estado', (ev) => receberEstado(JSON.parse(ev.data)));
    es.addEventListener('aviso', (ev) => receberAviso(JSON.parse(ev.data)));
    es.onerror = () => {
      $('#aoVivo').classList.add('off');
      $('#aoVivoTxt').textContent = 'reconectando…';
    };
  }

  function marcarNovas() {
    const ids = new Set(S.vendasHoje.map((v) => v.id));
    novas = vistos ? new Set([...ids].filter((id) => !vistos.has(id))) : new Set();
    vistos = ids;
  }

  // ---------- Render ----------
  // Colportor: só o painel dele e o ranking geral. O resto é de Diretor e Líder/Caixa.
  const ABAS_COLPORTOR = ['colportor', 'relatorio', 'pedidos', 'ranking'];
  const soColportor = () => Boolean(S?.soColportor || (eu?.colportor && !eu?.gestor));
  function render() {
    if (!S) return;
    document.body.classList.toggle('so-colportor', soColportor());
    if (soColportor()) {
      if (!ABAS_COLPORTOR.includes(aba)) { mostrarAba('colportor'); return; }
      $('#campanha').textContent = new Date(S.hoje + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
      if (!S.colportores.some((x) => x.id === colportorId)) colportorId = S.colportores[0]?.id;
      renderColportor();
      renderRelatorio();
      renderPedidos();
      renderRanking();
      return;
    }
    const c = S.campanha;
    $('#campanha').textContent = new Date(S.hoje + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
    if (!S.colportores.some((x) => x.id === colportorId)) colportorId = S.colportores[0]?.id;
    renderColportor();
    renderRelatorio();
    renderPedidos();
    renderGestao();
    renderRanking();
    renderMapa();
    renderMeta();
    renderEscala();
    renderLocais();
    renderLideres();
    renderAvaliacoes();
    renderEquipe();
    const b = $('#badgeCad');
    b.hidden = !S.cadastrosPendentes;
    b.textContent = S.cadastrosPendentes || '';
    $('#badgeMenu').hidden = !S.cadastrosPendentes;
    $('#badgeMenu').textContent = S.cadastrosPendentes || '';
    $('#chipDemo').hidden = !S.demo;
    $('#btnApresentacao').hidden = !(S.demo && eu?.diretor);
    $('#btnLimparDemo').hidden = !(SB && S.demo && eu?.diretor);
    $('#menuCampanha').textContent = `${S.campanha.nome} · ${S.equipe}`;
    if (eu?.diretor) carregarCadastros();
  }

  // Indicadores coloridos: cada um com a sua cor (jogo de cores) e um ícone opcional.
  const CORES = ['azul', 'verde', 'roxo', 'laranja', 'rosa', 'teal', 'indigo'];
  function kpis(el, itens) {
    const antes = Object.fromEntries([...el.querySelectorAll('.kpi')].map((k) => [k.dataset.k, k.querySelector('.valor').textContent]));
    el.innerHTML = itens.map(([rot, val, extra, o = {}], i) => `
      <div class="kpi${antes[rot] !== undefined && antes[rot] !== String(val) ? ' pisca' : ''}" data-k="${esc(rot)}" data-cor="${o.cor || CORES[i % CORES.length]}">
        ${o.ico ? `<span class="ico-kpi">${o.ico}</span>` : ''}<div class="rotulo">${esc(rot)}</div><div class="valor">${esc(val)}</div>${extra ? `<div class="extra">${esc(extra)}</div>` : ''}
      </div>`).join('');
  }
  // bloco colorido (tile): [cor, ícone, rótulo, valor, subtítulo em HTML]
  const tile = (cor, ico, rot, val, sub = '') => `<div class="tile" data-cor="${cor}"><div class="t-rot">${ico} ${esc(rot)}</div><div class="t-val">${val}</div>${sub ? `<div class="t-sub">${sub}</div>` : ''}</div>`;
  // venda com valor final diferente da tabela (ex.: crédito com a taxa do cartão)
  const difTabela = (v) => (!v.credito ? '' : ` <span class="acima"${v.credito < 0 ? ' style="color:var(--c-vermelho)"' : ''} title="Cliente pagou ${brl(v.valorFinal)}">${v.credito > 0 ? '＋' : '−'}${brl(Math.abs(v.credito))} ${v.credito > 0 ? 'acima' : 'abaixo'} da tabela</span>`);
  const iniciaisDe = (n) => String(n || '').split(' ').filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase();

  // Não existe fechamento: o que importa é se o colportor já relatou vendas hoje (lembrete às 21h).
  const lembreteDe = (c) => c.lembreteEm ?? c.fechamento?.lembreteEm ?? null;
  function relatos() {
    const total = S.colportores.length;
    const relataram = S.colportores.filter((c) => c.hoje.vendas > 0).length;
    return { total, relataram, semRelato: total - relataram };
  }
  function chipRelato(c) {
    if (c.hoje.vendas > 0) return '<span class="chip ok">✓ Relatou hoje</span>';
    if (lembreteDe(c)) return `<span class="chip bad">Sem relato · lembrete ${hora(lembreteDe(c))}</span>`;
    return '<span class="chip">Ainda sem vendas hoje · lembrete às 21h</span>';
  }

  // ---------- Relatório do dia (horas e ofertas) e desempenho ----------
  const pct1 = (v) => (v == null ? '—' : `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
  const n1 = (v) => (v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  const DIAS_SEM = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  // Redesenho em tempo real não apaga o valor que o líder está digitando
  function guardarDigitando() {
    const a = document.activeElement;
    if (!a || !a.matches?.('[data-valor-assist],[data-valor-hist]')) return null;
    return { sel: a.dataset.valorAssist ? `[data-valor-assist="${a.dataset.valorAssist}"]` : `[data-valor-hist="${a.dataset.valorHist}"]`, valor: a.value, ini: a.selectionStart };
  }
  function restaurarDigitando(g) {
    if (!g) return;
    const i = document.querySelector(g.sel); if (!i) return;
    i.value = g.valor; i.focus(); try { i.setSelectionRange(g.ini, g.ini); } catch { /* tipo sem seleção */ }
  }
  const valorTxt = (v) => (v == null ? '' : String(v.toFixed(2)).replace('.', ','));
  const rotDia = (d) => (d === S.hoje ? 'Hoje' : `${DIAS_SEM[new Date(`${d}T12:00:00Z`).getUTCDay()]} ${d.slice(8, 10)}/${d.slice(5, 7)}`);
  let diaColp = null; // colportor + dia que está no formulário (para não apagar o que a pessoa digita)
  function mediasDaEquipe() {
    if (S.mediasEquipe) return S.mediasEquipe;
    const e = S.desempenho?.equipe;
    return e ? { semana: e.semana, campanha: e.campanha } : null;
  }
  function preencherDia(c, dia) {
    const f = $('#formDia');
    const r = c.desempenho?.semanaDias.find((x) => x.dia === dia);
    const tem = r && (r.horas > 0 || r.ofertas > 0);
    f.horas.value = tem ? String(r.horas).replace('.', ',') : '';
    f.ofertas.value = tem ? r.ofertas : '';
    for (const k of ['oracoes', 'literatura', 'estudos']) f[k].value = tem && r[k] ? r[k] : '';
    diaColp = `${c.id}:${dia}`;
  }
  let periodoVida = 'semana';
  const ROT_P = { hoje: 'hoje', semana: 'na semana', campanha: 'na campanha' };
  // compara com a média da equipe: ▲ verde / ▼ vermelho
  const compara = (v, ref, fmt) => (ref == null || v == null ? '' : `<span class="${v >= ref ? 'val-bom' : 'val-ruim'}">${v >= ref ? '▲' : '▼'}</span> equipe <b>${fmt(ref)}</b>`);
  function barrasDias(el, dias, campo = 'valor') {
    const max = Math.max(1, ...dias.map((x) => x[campo] || 0));
    el.innerHTML = dias.map((x) => {
      const v = x[campo] || 0;
      return `<div class="bd${v ? '' : ' zero'}${x.dia === S.hoje ? ' hoje' : ''}" title="${rotDia(x.dia)}: ${brl(v)} · ${x.vendas} venda(s) · ${x.ofertas} ofertas"><em>${v ? brl0(v).replace('R$', '').trim() : ''}</em><i style="height:${Math.max(2, (v / max) * 100)}%"></i><small>${rotDia(x.dia)}</small></div>`;
    }).join('');
  }
  // "1 venda a cada 3 ofertas" e a conversão em %
  const porVenda = (p) => (p.ofertasPorVenda ? `1 a cada ${n1(p.ofertasPorVenda)}` : '—');
  const convTxt = (p) => (p.conversao != null && p.ofertasPorVenda ? `conversão <b>${pct1(p.conversao)}</b> · ` : '');
  const missao = (p) => `<span>🙏 <b>${p.oracoes || 0}</b> orações</span><span>📚 <b>${p.literatura || 0}</b> literaturas gratuitas</span><span>📖 <b>${p.estudos || 0}</b> estudos bíblicos</span>`;
  function renderMeuDia(c) {
    const d = c.desempenho;
    if (!d) { $('#cardDia').hidden = true; return; }
    $('#vidaAv').textContent = iniciaisDe(c.nome);
    $('#vidaNome').textContent = c.nome;
    $('#vidaSub').textContent = [c.segmento, c.regiao].filter(Boolean).join(' · ');
    const p = d[periodoVida]; const me = mediasDaEquipe(); const m = me?.[periodoVida] || me?.semana;
    const rot = ROT_P[periodoVida];
    $('#vidaTiles').innerHTML = [
      tile('verde', '💰', `Vendido ${rot}`, brl(p.valor), `${p.vendas} venda(s) · público <b>${brl(p.valorPublico)}</b>`),
      tile('azul', '📈', 'Média por dia', brl(p.valorPorDia), compara(p.valorPorDia, m?.valorPorDia, brl) || `${p.diasTrabalhados} dia(s) trabalhado(s)`),
      tile('laranja', '🎯', 'Ofertas por venda', porVenda(p), `${convTxt(p)}${n1(p.ofertasPorDia)} ofertas/dia · ${n1(p.horas)} h${m?.ofertasPorVenda ? ` · equipe <b>${n1(m.ofertasPorVenda)}</b>` : ''}`),
      tile('rosa', '🧾', 'Ticket médio', brl(p.ticketMedio), compara(p.vendas ? p.ticketMedio : null, m?.ticketMedio, brl) || 'por venda, ao público'),
    ].join('');
    $('#vidaMissao').innerHTML = missao(p);
    barrasDias($('#vidaBarras'), d.semanaDias);
    // lançamento manual (o normal é pelo WhatsApp)
    const f = $('#formDia');
    const dias = [...d.semanaDias].reverse().map((x) => x.dia);
    const atual = f.dia.value && dias.includes(f.dia.value) ? f.dia.value : S.hoje;
    const opts = dias.map((x) => `<option value="${x}">${rotDia(x)}</option>`).join('');
    if (f.dia.innerHTML !== opts) f.dia.innerHTML = opts;
    f.dia.value = atual;
    const digitando = f.contains(document.activeElement);
    if (diaColp !== `${c.id}:${atual}` || !digitando) preencherDia(c, atual);
    const st = $('#diaStatus');
    st.className = `chip ${d.relatoHoje ? 'ok' : 'warn'}`;
    st.textContent = d.relatoHoje ? `hoje: ${n1(d.relatoHoje.horas)} h · ${d.relatoHoje.ofertas} ofertas` : 'hoje sem horas/ofertas';
  }
  $('#segVida').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    mudarPeriodoRel(b.dataset.p);
  };
  $('#formDia').dia.onchange = () => { const c = S?.colportores.find((x) => x.id === colportorId); if (c) preencherDia(c, $('#formDia').dia.value); };
  $('#formDia').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('button');
    btn.disabled = true;
    try {
      await post(`/api/colportores/${colportorId}/dia`, { dia: f.dia.value, horas: f.horas.value, ofertas: f.ofertas.value, oracoes: f.oracoes.value, literatura: f.literatura.value, estudos: f.estudos.value });
      toast(`📋 Relatório de ${rotDia(f.dia.value).toLowerCase()} salvo.`);
      document.activeElement?.blur();
    } catch (err) { toast(err.message); }
    finally { btn.disabled = false; }
  };

  // Relatório: o colportor vê só o dele; a gestão escolhe "Equipe (geral)" ou um colportor — uma visão por vez
  let visaoRel = store.get('visaoRel') || 'geral';
  function renderRelatorio() {
    const sel = $('#selColpRel');
    const gestaoVe = !soColportor() && Boolean(S.desempenho);
    const opts = '<option value="geral">👥 Equipe (geral)</option>' + [...S.colportores].sort((a, b) => a.nome.localeCompare(b.nome)).map((c) => `<option value="${c.id}">👤 ${esc(c.nome)}</option>`).join('');
    if (sel.dataset.k !== opts) { sel.innerHTML = opts; sel.dataset.k = opts; }
    $('#barraRel').hidden = !gestaoVe;
    $('#rotMenuRel').textContent = soColportor() ? 'Meu desempenho' : 'Relatório';
    TITULOS.relatorio = soColportor() ? 'Meu desempenho' : 'Relatório diário';
    if (aba === 'relatorio') $('#tituloPagina').textContent = TITULOS.relatorio;
    if (gestaoVe && visaoRel !== 'geral' && !S.colportores.some((x) => x.id === visaoRel)) visaoRel = 'geral';
    const geral = gestaoVe && visaoRel === 'geral';
    sel.value = gestaoVe ? visaoRel : colportorId;
    const c = S.colportores.find((x) => x.id === (gestaoVe && !geral ? visaoRel : colportorId));
    $('#cardDia').hidden = geral || !c;
    if (!geral && c) renderMeuDia(c);
    renderDesempenho();
    $('#cardDesempenho').hidden = !geral;
  }
  const verRelatorioDe = (v) => {
    visaoRel = v; store.set('visaoRel', v);
    if (v !== 'geral') { colportorId = v; store.set('colportor', v); }
    render();
  };
  $('#selColpRel').onchange = (e) => verRelatorioDe(e.target.value);

  let periodoDsp = 'semana';
  // Hoje · Semana · Campanha valem para as duas visões (equipe e colportor)
  function mudarPeriodoRel(p) {
    periodoVida = p; periodoDsp = p;
    $$('#segVida button, #segDesempenho button').forEach((x) => x.classList.toggle('ativo', x.dataset.p === p));
    if (S) renderRelatorio();
  }
  $$('#segDesempenho button').forEach((b) => (b.onclick = () => mudarPeriodoRel(b.dataset.p)));
  function renderDesempenho() {
    const D = S.desempenho;
    $('#cardDesempenho').hidden = !D;
    if (!D) return;
    const e = D.equipe[periodoDsp];
    const rot = ROT_P[periodoDsp];
    const nC = S.colportores.length || 1;
    $('#kpisDesempenho').innerHTML = [
      tile('verde', '💰', `Vendido ${rot}`, brl(e.valor), `valor de compra · público <b>${brl(e.valorPublico)}</b> · ${e.vendas} vendas`),
      tile('roxo', '👤', 'Média por colportor', brl(e.valor / nC), `por dia trabalhado <b>${brl(e.valorPorDia)}</b>`),
      tile('laranja', '🎯', 'Ofertas por venda', porVenda(e), `${convTxt(e)}${n1(e.ofertasPorDia)} ofertas/dia · ${n1(e.ofertasPorHora)} por hora`),
      tile('rosa', '🧾', 'Ticket médio', brl(e.ticketMedio), 'por venda, ao público'),
    ].join('');
    const cls = (v, ref) => (v == null || ref == null ? '' : v >= ref ? 'val-bom' : 'val-ruim');
    const linhas = S.colportores.map((c) => ({ c, p: c.desempenho?.[periodoDsp] })).filter((x) => x.p)
      .sort((a, b) => b.p.valor - a.p.valor || b.p.ofertas - a.p.ofertas);
    const maxV = Math.max(1, ...linhas.map((x) => x.p.valor));
    $('#tabDesempenho').innerHTML = linhas.length ? `<thead><tr><th>Colportor</th><th class="num">Vendido (compra)</th><th class="num">Por dia</th><th class="num">Ofertas p/ venda</th><th class="num">Ticket</th></tr></thead>
      <tbody>${linhas.map(({ c, p }, i) => `<tr data-cor="${CORES[i % CORES.length]}">
        <td><button class="link nome-c" data-ver-colp="${c.id}" style="color:var(--text)"><span class="av">${esc(iniciaisDe(c.nome))}</span><span>${esc(c.nome)}${periodoDsp === 'hoje' && !c.desempenho.relatoHoje ? ' <span class="chip bad">sem relato</span>' : ''}<br><span class="dica">${esc(c.segmento || '')}</span></span></button></td>
        <td class="num"><b>${brl(p.valor)}</b><div class="mini-barra"><i style="width:${(p.valor / maxV) * 100}%"></i></div></td>
        <td class="num ${cls(p.valorPorDia, e.valorPorDia)}">${brl(p.valorPorDia)}</td>
        <td class="num ${cls(p.conversao, e.conversao)}">${p.ofertasPorVenda ? `1 a cada ${n1(p.ofertasPorVenda)}<br><small class="dica">${pct1(p.conversao)}</small>` : '—'}</td>
        <td class="num ${cls(p.vendas ? p.ticketMedio : null, e.ticketMedio)}">${brl(p.ticketMedio)}</td></tr>`).join('')}</tbody>
`
      : '<tbody><tr><td class="vazio">Nenhum colportor ainda.</td></tr></tbody>';
    $('#equipeMissao').innerHTML = missao(e);
    barrasDias($('#barrasSemanaEquipe'), D.semanaDias);
  }
  $('#tabDesempenho').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-ver-colp]'); if (!b) return;
    verRelatorioDe(b.dataset.verColp);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  function renderMinhasAssist(c) {
    const lista = S.minhasAssistencias || (S.escala || []).filter((v) => v.colportorId === c?.id && v.dia >= new Date(Date.parse(S.hoje + 'T12:00:00Z') - 7 * 864e5).toISOString().slice(0, 10))
      .sort((a, b) => a.dia.localeCompare(b.dia)).map((v) => ({ ...v, lider: S.gestores?.find((g) => g.id === v.liderId)?.nome || 'Líder' }));
    $('#cardMinhasAssist').hidden = !c || !lista.length;
    if (!lista.length) return;
    $('#minhasAssist').innerHTML = lista.map((v, i) => {
      const feita = v.status === 'realizada'; const futura = v.dia > S.hoje;
      return `<div class="assist-card" data-cor="${feita ? 'verde' : v.dia === S.hoje ? 'laranja' : CORES[i % CORES.length]}">
        <div class="ad"><b>${v.dia.slice(8, 10)}</b><small>${DIAS_SEM[new Date(`${v.dia}T12:00:00Z`).getUTCDay()]}</small></div>
        <div style="flex:1"><b>${esc(v.lider)}</b><br><small class="dica">${esc(v.turno)}${v.dia === S.hoje ? ' · <b>hoje</b>' : ''}</small></div>
        <span class="status-pill ${feita ? 'bom' : futura || v.dia === S.hoje ? 'neutro' : 'ruim'}">${feita ? '✓ feita' : futura ? '🗓️ marcada' : v.dia === S.hoje ? '🎒 hoje' : 'não feita'}</span>
      </div>`;
    }).join('');
  }

  function renderColportor() {
    const sel = $('#selColportor');
    const optsC = [...S.colportores].sort((a, b) => a.nome.localeCompare(b.nome)).map((c) => `<option value="${c.id}">${esc(c.nome)}</option>`).join('');
    if (sel.dataset.k !== optsC) { sel.innerHTML = optsC; sel.dataset.k = optsC; }
    if (eu?.colportor) colportorId = eu.colportor.id;
    sel.closest('label').hidden = Boolean(eu?.colportor);
    sel.value = colportorId;
    const c = S.colportores.find((x) => x.id === colportorId);
    $('#btnNovaVenda').disabled = !c;
    renderMinhasAssist(c);
    // simulador do bot: só para a gestão testar (o colportor usa o WhatsApp de verdade)
    $('#cardChat').hidden = Boolean(eu?.colportor);
    $('#cardMeta').hidden = !c;
    $('#chatForm').querySelector('button').disabled = !c;
    if (!c) {
      $('#kpisColportor').innerHTML = '';
      $('#fechColportor').innerHTML = '';
      $('#listaVendasColportor').innerHTML = `<li class="vazio-bloco">Nenhum colportor cadastrado ainda.<br><button class="btn primario" data-ir="cadastro">Ir para o cadastro</button></li>`;
      $('#chatMsgs').innerHTML = '<p class="dica" style="text-align:center">O simulador fica disponível quando houver colportores aprovados.</p>';
      chatCount = '';
      return;
    }
    const pos = S.rankingHoje.find((r) => r.colportorId === c.id);
    const posC = S.rankingCampanha.find((r) => r.colportorId === c.id);
    const total = S.totalColportores ?? S.colportores.length;
    const dc = c.desempenho?.campanha;
    const me = mediasDaEquipe()?.campanha;
    const m = c.meta?.definida ? c.meta : null;
    const vsEquipe = (v, ref, fmt) => (ref == null || !dc?.diasTrabalhados ? '' : v >= ref ? ` · ▲ acima da equipe (${fmt(ref)})` : ` · ▼ abaixo da equipe (${fmt(ref)})`);
    kpis($('#kpisColportor'), [
      ['Hoje', brl(c.hoje.valor), `valor de compra · ${c.hoje.vendas} venda(s) · público ${brl(c.hoje.valorPublico)}`, { cor: 'azul', ico: '☀️' }],
      ['Posição na campanha', posC?.valorPublico ? `${posC.pos}º de ${total}` : '—', pos?.valorPublico ? `${pos.pos}º no pódio de hoje${pos.pos <= 3 ? ' 🏆' : ''}` : 'hoje ainda sem pódio', { cor: 'laranja', ico: '🏆' }],
      ...(c.meta?.definida ? [] : [['Campanha', brl(c.campanha.valor), `valor de compra · ${c.campanha.vendas} vendas${c.campanha.credito ? ` · ＋${brl(c.campanha.credito)} acima da tabela` : ''}`, { cor: 'verde', ico: '💰' }]]),
    ]);
    renderMetaPessoal(c);
    renderSaldo(c);
    $('#fechColportor').outerHTML = `<span id="fechColportor">${chipRelato(c)}</span>`;

    const vendas = S.vendasHoje.filter((v) => v.colportorId === c.id);
    $('#listaVendasColportor').innerHTML = vendas.length ? vendas.map((v) => `
      <li class="${v.desfeita ? 'desfeita' : ''} ${novas.has(v.id) ? 'nova' : ''}">
        <span class="hora">${hora(v.criadaEm)}</span>
        <span class="desc">${v.qtd}x ${esc(v.produto)}${difTabela(v)}${v.pagamento === PARCELADO ? '<span class="origem">📅 parcelado</span>' : ''}${v.pedidoId ? '<span class="origem">📦 pedido</span>' : ''}<span class="origem">${v.origem === 'whatsapp' ? 'WhatsApp' : 'app'}</span>${v.lancadaPor ? `<span class="origem">lançada por ${esc(lancadoPor(v.lancadaPor))}</span>` : ''}${v.correcoes ? '<span class="origem">corrigida</span>' : ''}</span>
        <span class="val">${brl(v.valor)}<small class="pub">público ${brl(v.valorPublico ?? v.valor)}</small></span>
        ${v.desfeita ? '<span class="dica">desfeita</span>' : `<button class="btn pequeno" data-desfazer="${v.id}">Desfazer</button>`}
      </li>`).join('') : '<li class="vazio">Nenhuma venda hoje. Toque em <b>＋ Nova venda</b> ou envie pelo WhatsApp.</li>';

    agendarHistorico(c);

    // Chat
    const msgs = (S.conversas[c.id] || []).slice(-60);
    const box = $('#chatMsgs');
    const chave = `${c.id}:${msgs.length}:${msgs.at(-1)?.em}`;
    if (chave !== chatCount) {
      chatCount = chave;
      // separador de data: mensagens de dias diferentes não parecem repetidas (ex.: o lembrete das 21h de cada dia)
      const diaMsg = (iso) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit' });
      let diaAnt = '';
      box.innerHTML = msgs.length ? msgs.map((m) => {
        const d = diaMsg(m.em);
        const sep = d !== diaAnt ? `<div class="chat-dia"><span>${d === diaMsg(new Date().toISOString()) ? 'hoje' : d}</span></div>` : '';
        diaAnt = d;
        return `${sep}
        <div class="bolha ${m.de}">${formatarWa(m.texto)}<span class="h">${hora(m.em)}</span></div>`;
      }).join('')
        : '<p class="dica" style="text-align:center">Envie uma venda, por exemplo: <b>vendi 2x Mente Positiva pix</b></p>';
      box.scrollTop = box.scrollHeight;
    }
    $('#chatBotoes').innerHTML = botoesChat.map((b) => `<button class="btn pequeno" data-chat="${esc(b)}">${esc(b)}</button>`).join('');
  }

  // ---------- Histórico de vendas (ver, corrigir, apagar e baixar) ----------
  const hist = { cid: null, dados: null, timer: null, aberto: new Set() };
  let corrigindoVenda = null;
  const diaHist = (d) => new Date(d + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
  function agendarHistorico(c) {
    if (aba !== 'colportor' || !c) return;
    if (hist.cid !== c.id) { hist.cid = c.id; hist.dados = null; hist.aberto.clear(); corrigindoVenda = null; renderHistorico(); }
    clearTimeout(hist.timer);
    hist.timer = setTimeout(() => carregarHistorico(c.id), hist.dados ? 700 : 0);
  }
  async function carregarHistorico(cid) {
    try {
      const res = await chamar(`/api/vendas?colportorId=${encodeURIComponent(cid)}`);
      const j = await res.json();
      if (!res.ok) throw new Error(j.erro || `Erro ${res.status}`);
      if (cid !== hist.cid) return;
      hist.dados = j;
      renderHistorico();
    } catch (e) { if (!hist.dados) $('#histVendas').innerHTML = `<p class="dica">Não foi possível carregar o histórico: ${esc(e.message)}</p>`; }
  }
  function renderHistorico() {
    const box = $('#histVendas');
    if (!hist.dados) { $('#histResumo').innerHTML = ''; box.innerHTML = '<p class="dica">Carregando…</p>'; return; }
    if (corrigindoVenda && box.querySelector('.hv-form')) return; // não apaga o que está sendo digitado
    const { vendas, total } = hist.dados;
    // destaque: total da campanha + barrinhas dos últimos 10 dias
    const porDia = new Map();
    vendas.filter((v) => !v.desfeita).forEach((v) => porDia.set(v.dia, (porDia.get(v.dia) || 0) + v.valor));
    const ult = []; for (let i = 9; i >= 0; i--) { const d = new Date(S.hoje + 'T12:00:00'); d.setDate(d.getDate() - i); const k = d.toISOString().slice(0, 10); if (k >= S.campanha.inicio) ult.push(k); }
    const max = Math.max(1, ...ult.map((k) => porDia.get(k) || 0));
    $('#histResumo').innerHTML = `<div class="hv-hero">
      <div class="hv-hero-top"><span class="hv-rot">Campanha até agora</span>${vendas.length ? '<button class="hv-baixar" id="btnBaixarHist" type="button">⬇️ Planilha</button>' : ''}</div>
      <div class="hv-hero-val">${brl(total.valor)}<small>em compra</small></div>
      <div class="hv-hero-sub">${total.vendas} venda${total.vendas === 1 ? '' : 's'} · ${total.itens} ite${total.itens === 1 ? 'm' : 'ns'}</div>
      ${ult.length > 1 ? `<div class="hv-barras">${ult.map((k) => `<span title="${diaHist(k)}: ${brl(porDia.get(k) || 0)}" class="${k === S.hoje ? 'hoje' : ''}"><i style="height:${Math.max(6, Math.round(((porDia.get(k) || 0) / max) * 100))}%" class="${porDia.get(k) ? '' : 'zero'}"></i><b>${k.slice(8, 10)}</b></span>`).join('')}</div>` : ''}
    </div>`;
    if (!vendas.length) { box.innerHTML = '<p class="vazio">Nenhuma venda na campanha ainda.</p>'; return; }
    const dias = [...new Set(vendas.map((v) => v.dia))];
    if (!hist.aberto.size) hist.aberto.add(dias[0]);
    box.innerHTML = dias.map((d) => {
      const vs = vendas.filter((v) => v.dia === d);
      const at = vs.filter((v) => !v.desfeita);
      const tot = at.reduce((s, v) => s + v.valor, 0);
      return `<details class="hv-dia" data-hv-dia="${d}" ${hist.aberto.has(d) ? 'open' : ''}>
        <summary><span class="hv-data">${diaHist(d)}${d === S.hoje ? '<em>hoje</em>' : ''}</span><span class="hv-qtd">${at.length} venda${at.length === 1 ? '' : 's'}</span><span class="hv-tot">${brl(tot)}</span></summary>
        <ul class="hv-lista">${vs.map(itemHistorico).join('')}</ul>
      </details>`;
    }).join('');
  }
  function itemHistorico(v) {
    const fixa = v.pagamento === PARCELADO || v.pedidoId;
    if (corrigindoVenda === v.id) {
      const prods = S.produtos.filter((p) => !p.indisponivel || p.id === v.produtoId);
      return `<li class="hv-form"><form data-hv-form="${v.id}">
        <label class="hv-prod">Produto<select name="produtoId">${prods.map((p) => `<option value="${p.id}" ${p.id === v.produtoId ? 'selected' : ''}>${esc(p.nomeCurto || p.nome)} — ${brl(p.preco)}</option>`).join('')}</select></label>
        <label>Qtd<input name="qtd" type="number" min="1" max="999" value="${v.qtd}" required /></label>
        <label>Dia<input name="dia" type="date" min="${S.campanha.inicio}" max="${S.hoje}" value="${v.dia}" /></label>
        <label class="hv-prod">Pagamento<select name="pagamento">${PAGAMENTOS.filter((p) => p !== PARCELADO).map((p) => `<option ${p === v.pagamento ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        <div class="hv-acoes"><button class="btn pequeno" type="button" data-hv-cancelar>Cancelar</button><button class="btn primario pequeno">Salvar</button></div>
      </form></li>`;
    }
    const sel = hist.sel === v.id && !v.desfeita;
    return `<li class="hv-item ${v.desfeita ? 'desfeita' : ''} ${sel ? 'sel' : ''}" data-hv-item="${v.id}">
      <span class="hv-ico">${ICO_PAG[v.pagamento] || '🧾'}</span>
      <span class="hv-txt"><b>${v.qtd > 1 ? `${v.qtd}× ` : ''}${esc(v.produto)}</b><small>${hora(v.criadaEm)} · ${esc(v.pagamento === PARCELADO ? 'Parcelado' : v.pagamento)}${v.pedidoId ? ' · pedido' : ''}${v.desfeita ? ' · apagada' : v.correcoes ? ' · corrigida' : ''}</small></span>
      <span class="hv-val">${brl(v.valor)}</span>
      ${sel ? `<span class="hv-botoes">${fixa ? '<small class="dica">parcelado/pedido: apague e lance de novo</small>' : `<button class="btn pequeno" data-hv-corrigir="${v.id}">✏️ Corrigir</button>`}<button class="btn pequeno hv-apagar" data-hv-apagar="${v.id}">🗑️ Apagar</button></span>` : ''}
    </li>`;
  }
  $('#histVendas').addEventListener('toggle', (e) => {
    const d = e.target.closest?.('[data-hv-dia]');
    if (d) { if (d.open) hist.aberto.add(d.dataset.hvDia); else hist.aberto.delete(d.dataset.hvDia); }
  }, true);
  $('#histResumo').addEventListener('click', (e) => { if (e.target.closest('#btnBaixarHist')) baixarHistorico(); });
  $('#histVendas').addEventListener('click', async (e) => {
    const it = e.target.closest('[data-hv-item]');
    if (it && !e.target.closest('button')) { hist.sel = hist.sel === it.dataset.hvItem ? null : it.dataset.hvItem; renderHistorico(); return; }
    const cor = e.target.closest('[data-hv-corrigir]');
    if (cor) { corrigindoVenda = cor.dataset.hvCorrigir; renderHistorico(); return; }
    if (e.target.closest('[data-hv-cancelar]')) { corrigindoVenda = null; renderHistorico(); return; }
    const ap = e.target.closest('[data-hv-apagar]');
    if (ap) {
      const v = hist.dados?.vendas.find((x) => x.id === ap.dataset.hvApagar);
      if (!v || !confirm(`Apagar esta venda?\n\n${v.qtd}x ${v.produto} — ${brl(v.valor)} (${v.pagamento})\n${diaHist(v.dia)}\n\nEla sai da meta, do ranking e do saldo.`)) return;
      ap.disabled = true;
      try { const r = await post(`/api/vendas/${v.id}/desfazer`); toast(r.jaDesfeita ? 'Essa venda já estava apagada.' : `🗑️ Venda apagada: ${r.resumo}`); }
      catch (err) { toast(err.message); }
      carregarHistorico(hist.cid);
    }
  });
  $('#histVendas').addEventListener('submit', async (e) => {
    const f = e.target.closest('[data-hv-form]');
    if (!f) return;
    e.preventDefault();
    const b = Object.fromEntries(new FormData(f));
    f.querySelector('button').disabled = true;
    try {
      const r = await post(`/api/vendas/${f.dataset.hvForm}/corrigir`, b);
      toast(`✏️ Venda corrigida: ${r.resumo}`);
      corrigindoVenda = null;
      await carregarHistorico(hist.cid);
    } catch (err) { toast(err.message); f.querySelector('button').disabled = false; }
  });
  function baixarHistorico() {
    const vs = hist.dados?.vendas || [];
    if (!vs.length) return;
    const c = S.colportores.find((x) => x.id === hist.cid);
    const num = (x) => (x || 0).toFixed(2).replace('.', ',');
    const cel = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
    const linhas = [['Data', 'Hora', 'Produto', 'Qtd', 'Pagamento', 'Valor de compra (R$)', 'Valor ao público (R$)', 'Origem', 'Situação']]
      .concat([...vs].reverse().map((v) => [v.dia.split('-').reverse().join('/'), hora(v.criadaEm), v.produto, v.qtd, v.pagamento, num(v.valor), num(v.valorPublico),
        v.pedidoId ? 'Pedido' : v.origem === 'whatsapp' ? 'WhatsApp' : 'App', v.desfeita ? 'Apagada' : v.correcoes ? 'Corrigida' : 'Ativa']));
    const csv = '\ufeff' + linhas.map((l) => l.map(cel).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const el = Object.assign(document.createElement('a'), { href: url, download: `vendas-${(c?.nome || 'colportor').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '-').toLowerCase()}-${S.hoje}.csv` });
    document.body.appendChild(el); el.click(); el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  let editandoMeta = false;
  const dataBr = (d) => d.split('-').reverse().join('/');
  function renderMetaPessoal(c) {
    const m = c.meta;                         // null | {definida:false, opcaoBolsa} | {definida:true, ...}
    const bolsa = m?.opcaoBolsa;
    const form = $('#formMeta');
    const editar = editandoMeta || !m?.definida;
    form.hidden = !editar;
    $('#btnEditarMeta').hidden = !m?.definida || editandoMeta;
    $('#opBolsa').hidden = !bolsa;
    $('#opBolsaTxt').textContent = bolsa ? `${bolsa.curso}${bolsa.faculdade ? ` (${bolsa.faculdade})` : ''}: ${brl0(bolsa.valor)}` : '';
    $('#semBolsa').hidden = Boolean(bolsa);
    $('#semBolsa').textContent = c.curso
      ? `O curso "${c.curso}"${c.faculdade ? ` (${c.faculdade})` : ''} ainda não tem meta de bolsa cadastrada pelo Diretor. Você pode definir a sua própria meta.`
      : 'Defina a sua própria meta.';
    if (editar && form.dataset.para !== c.id) {   // preenche só ao abrir, para não apagar o que está sendo digitado
      form.dataset.para = c.id;
      const tipo = m?.definida ? m.tipo : (bolsa ? 'bolsa' : 'propria');
      form.tipo.value = bolsa ? tipo : 'propria';
      form.metaValor.value = m?.definida && m.tipo === 'propria' ? String(m.valor).replace('.', ',') : '';
      form.ate.min = S.hoje;
      form.ate.max = S.campanha.fim || '';
      form.ate.value = m?.definida && m.ate ? m.ate : '';
      atualizarCampoValor();
    }
    if (!m?.definida) {
      $('#metaResumo').innerHTML = `<p class="dica">${bolsa ? 'Quer bater a bolsa do seu curso? Escolha abaixo e informe até que data vai colportar.' : 'Defina sua meta da campanha e até que data vai colportar.'} O app calcula quanto precisa vender por dia.</p>`;
      return;
    }
    const dc = c.desempenho?.campanha;
    const ritmoOk = dc && dc.valorPorDia >= m.necessarioPorDia;
    const R = 60; const C = 2 * Math.PI * R; const f = Math.max(0, Math.min(1, m.pct));
    const corAnel = m.falta <= 0 ? 'var(--c-verde)' : m.pct >= 0.5 ? 'var(--c-azul)' : 'var(--c-laranja)';
    $('#metaResumo').innerHTML = `
      <p class="dica" style="margin-top:0">${m.tipo === 'bolsa' ? `🎓 Meta da bolsa de ${esc(bolsa?.curso || c.curso)}${bolsa?.faculdade ? ` (${esc(bolsa.faculdade)})` : ''}` : '🎯 Meta própria'} · conta o valor de compra (preço colportor)</p>
      <div class="meta-dash">
        <div class="meta-anel">
          <svg viewBox="0 0 150 150"><circle class="fundo" cx="75" cy="75" r="${R}"/><circle class="valor" cx="75" cy="75" r="${R}" stroke="${corAnel}" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - f)}"/></svg>
          <div class="centro"><b>${pct(m.pct)}</b><small>da meta</small></div>
        </div>
        <div class="tiles">
          ${tile('azul', '🎯', 'Meta', brl(m.valor), `${m.tipo === 'bolsa' ? 'bolsa do curso' : 'meta própria'}`)}
          ${tile('verde', '💰', 'Realizado', brl(m.realizado), `público <b>${brl(m.realizadoPublico)}</b> · ${c.campanha?.vendas ?? 0} vendas`)}
          ${tile(m.falta ? 'laranja' : 'verde', m.falta ? '⏳' : '🏁', 'Falta', m.falta ? brl(m.falta) : 'Meta batida 🎉')}
          ${m.ate
            ? tile('roxo', '📅', 'Colporto até', dataBr(m.ate), m.encerrou ? 'período encerrado' : `<b>${m.diasRestantes}</b> dia${m.diasRestantes === 1 ? '' : 's'} de trabalho (sem sábados)`)
            : tile('roxo', '📅', 'Dias trabalhados', `${m.diasTrabalhados} de ${m.dias}`, 'toque em editar e informe a data final')}
          ${m.falta ? tile(ritmoOk ? 'teal' : 'rosa', ritmoOk ? '✅' : '⚡', 'Preciso por dia', brl(m.necessarioPorDia), dc?.diasTrabalhados ? `hoje faço <b>${brl(dc.valorPorDia)}</b>/dia ${ritmoOk ? '— no ritmo!' : '— acelerar'}` : '') : ''}
        </div>
      </div>`;
  }
  function atualizarCampoValor() {
    const propria = $('#formMeta').tipo.value !== 'bolsa';
    $('#campoValorMeta').hidden = !propria;
    $('#formMeta').metaValor.required = propria;
  }
  $$('#formMeta input[name=tipo]').forEach((r) => (r.onchange = () => {
    atualizarCampoValor();
    if (r.value === 'propria') setTimeout(() => $('#formMeta').metaValor.focus(), 30);
  }));
  $('#btnEditarMeta').onclick = () => { editandoMeta = true; $('#formMeta').dataset.para = ''; renderColportor(); };
  $('#formMeta').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await post(`/api/colportores/${colportorId}/meta`, {
        tipo: f.get('tipo') || 'propria', metaValor: f.get('metaValor'), ate: f.get('ate'),
      });
      editandoMeta = false;
      e.target.dataset.para = '';
      toast('🎯 Meta salva.');
    } catch (err) { toast(err.message); }
  };

  // *negrito* do WhatsApp
  const formatarWa = (t) => esc(t).replace(/\*([^*\n]+)\*/g, '<b>$1</b>');

  let diaRelatos = null; // dia escolhido na Gestão (hoje, ontem ou outro)
  function renderGestao() {
    renderMensagem();
    // vendido hoje, relatos e meta já estão no Painel e no título dos Relatos: sem cartões repetidos aqui
    $('#kpisGestao').hidden = true;

    // ----- relatos de um dia (hoje, ontem ou outro dos últimos 21) -----
    const dias = Object.keys(S.relatosDias || {}).sort().reverse();
    if (!diaRelatos || !dias.includes(diaRelatos)) diaRelatos = S.hoje;
    const ontem = dias[1];
    $('#diasRelatos').innerHTML = `
      <button data-dia-rel="${S.hoje}" class="${diaRelatos === S.hoje ? 'ativo' : ''}">Hoje</button>
      ${ontem ? `<button data-dia-rel="${ontem}" class="${diaRelatos === ontem ? 'ativo' : ''}">Ontem</button>` : ''}
      <select id="diaRelSel" aria-label="Outro dia">${dias.map((d) => `<option value="${d}"${d === diaRelatos ? ' selected' : ''}>${rotDia(d)}</option>`).join('')}</select>`;
    const L = S.relatosDias?.[diaRelatos] || {};
    const eHoje = diaRelatos === S.hoje;
    const relat = S.colportores.filter((c) => L[c.id]?.vendas > 0).length;
    $('#tituloRelatos').textContent = `📋 Relatos — ${eHoje ? 'hoje' : rotDia(diaRelatos)}`;
    $('#resumoFech').textContent = `${relat} relataram · ${S.colportores.length - relat} sem relato`;
    $('#btnLembrete').hidden = !eHoje;
    const linhas = [...S.colportores].sort((a, b) => ((L[b.id]?.valor || 0) - (L[a.id]?.valor || 0)) || a.nome.localeCompare(b.nome));
    $('#tabFech').innerHTML = `
      <thead><tr><th>Colportor</th><th>Situação</th><th class="num">Vendas</th><th class="num">Horas · ofertas</th><th class="num">Última venda</th><th class="num">Lembrete 21h</th></tr></thead>
      <tbody>${linhas.length ? '' : '<tr><td colspan="6" class="vazio">Nenhum colportor cadastrado ainda.</td></tr>'}${linhas.map((c) => {
        const r = L[c.id] || {};
        const ok = r.vendas > 0;
        return `<tr data-cor="${ok ? 'verde' : 'vermelho'}">
          <td><div class="nome-c"><span class="av">${esc(iniciaisDe(c.nome))}</span>${esc(c.nome)}</div></td>
          <td>${ok ? '<span class="status-pill bom">✓ Relatou</span>' : '<span class="status-pill ruim">✗ Sem relato</span>'}</td>
          <td class="num"><b>${brl(r.valor || 0)}</b><br><span class="dica">${r.vendas || 0} venda(s) · público ${brl(r.valorPublico || 0)}</span></td>
          <td class="num">${r.horas != null ? `${n1(r.horas)} h · ${r.ofertas} ofertas` : '<span class="dica">—</span>'}</td>
          <td class="num">${r.ultima ? hora(r.ultima) : '—'}</td>
          <td class="num">${r.lembrete ? hora(r.lembrete) : '—'}</td>
        </tr>`;
      }).join('')}</tbody>`;

    $('#qtdVendasHoje').textContent = `${S.kpis.vendasHoje} ativas`;
    $('#tabVendas').innerHTML = S.vendasHoje.length ? `
      <thead><tr><th>Hora</th><th>Colportor</th><th>Produto</th><th class="num">Compra</th><th class="num">Público</th><th>Origem</th></tr></thead>
      <tbody>${S.vendasHoje.map((v, i) => `
        <tr class="${v.desfeita ? 'desfeita' : ''} ${novas.has(v.id) ? 'nova' : ''}" data-cor="${v.desfeita ? 'vermelho' : CORES[i % CORES.length]}">
          <td class="num">${hora(v.criadaEm)}</td><td><b>${esc(v.colportor)}</b></td><td>${v.qtd}x ${esc(v.produto)}${difTabela(v)}</td>
          <td class="num">${brl(v.valor)}</td><td class="num">${brl(v.valorPublico ?? v.valor)}</td>
          <td>${v.origem === 'whatsapp' ? 'WhatsApp' : 'App'}${v.lancadaPor ? ` · por ${esc(lancadoPor(v.lancadaPor))}` : ''}${v.correcoes ? ' · corrigida' : ''}${v.desfeita ? ' · <b>desfeita</b>' : ''}</td>
        </tr>`).join('')}</tbody>` : '<tbody><tr><td class="vazio">Nenhuma venda hoje ainda.</td></tr></tbody>';
  }
  $('#diasRelatos').addEventListener('click', (e) => { const b = e.target.closest('[data-dia-rel]'); if (b) { diaRelatos = b.dataset.diaRel; renderGestao(); } });
  $('#diasRelatos').addEventListener('change', (e) => { if (e.target.id === 'diaRelSel') { diaRelatos = e.target.value; renderGestao(); } });

  // ---------- Desafios ----------
  const ICONE_CAT = { vendas: '💰', qtdVendas: '🧾', ofertas: '🗣️', horas: '⏱️', conversao: '🎯' };
  const valorCat = (cat, v) => (cat === 'vendas' ? brl(v) : cat === 'conversao' ? pct1(v) : cat === 'horas' ? `${n1(v)} h` : cat === 'qtdVendas' ? `${v} venda(s)` : `${v} ofertas`);
  const periodoTxt = (d) => (d.inicio === d.fim ? rotDia(d.inicio) : `${dataBr(d.inicio).slice(0, 5)} a ${dataBr(d.fim).slice(0, 5)}`);
  function renderDesafios() {
    const lider = Boolean(eu?.gestor) || (!SB && !soColportor());
    $('#btnNovoDesafio').hidden = !lider || !$('#formDesafio').hidden;
    const lista = S.desafios || [];
    const meu = eu?.colportor?.id;
    const medalha = ['🥇', '🥈', '🥉'];
    $('#listaDesafios').innerHTML = lista.length ? lista.map((d) => `
      <div class="desafio ${d.status}">
        <div class="desafio-topo">
          <div><b>${esc(d.nome)}</b> <span class="dica">· ${periodoTxt(d)}</span></div>
          <span class="chip ${d.status === 'andamento' ? 'ok' : d.status === 'proximo' ? 'warn' : ''}">${{ andamento: 'em andamento', proximo: 'começa ' + rotDia(d.inicio).toLowerCase(), encerrado: 'encerrado' }[d.status]}</span>
          ${lider ? `<button class="link" data-remover-desafio="${d.id}" data-nome="${esc(d.nome)}" type="button">remover</button>` : ''}
        </div>
        ${(d.premios || []).length ? `<div class="premios">
          <div class="dica premios-tit">🎁 Prêmios · ${ICONE_CAT[d.premioCategoria] || ''} ${esc(NOME_CAT[d.premioCategoria] || '')}</div>
          <div class="premios-lista">${d.premios.map((p) => {
            const ganhador = d.status === 'encerrado' ? d.placar.find((c) => c.categoria === d.premioCategoria)?.linhas.find((l) => l.pos === p.lugar) : null;
            return `<div class="premio">
              ${p.foto ? `<img src="${esc(p.foto)}" alt="${esc(p.texto || 'Prêmio')}" data-ver-foto="${esc(p.foto)}" loading="lazy" />` : '<div class="premio-sem-foto">🎁</div>'}
              <div><b>${medalha[p.lugar - 1]} ${p.lugar}º lugar</b><div>${esc(p.texto || '')}</div>${ganhador ? `<div class="sou-eu">🏆 ${esc(ganhador.nome)}</div>` : ''}
              ${lider ? `<button class="link" data-foto-desafio="${d.id}" data-lugar="${p.lugar}" type="button">📷 ${p.foto ? 'trocar foto' : 'pôr foto'}</button>` : ''}</div>
            </div>`;
          }).join('')}</div></div>` : ''}
        ${d.status === 'proximo' ? '' : `<div class="desafio-cats">${d.placar.map((c) => {
          const top = c.linhas.slice(0, 3);
          const eu1 = meu && !top.some((l) => l.colportorId === meu) ? c.linhas.find((l) => l.colportorId === meu) : null;
          return `<div class="desafio-cat"><div class="cat-tit">${ICONE_CAT[c.categoria] || ''} ${esc(c.nome)}${d.status === 'encerrado' && top[0] ? ' · campeão' : ''}</div>
            ${top.length ? `<ol>${top.map((l) => `<li class="${l.colportorId === meu ? 'sou-eu' : ''}">${medalha[l.pos - 1]} ${esc(nomeSobrenome(l.nome))} <b>${valorCat(c.categoria, l.valor)}</b></li>`).join('')}</ol>` : '<p class="dica">Ninguém pontuou ainda.</p>'}
            ${eu1 ? `<p class="dica sou-eu">Você: ${eu1.pos}º · ${valorCat(c.categoria, eu1.valor)}</p>` : ''}</div>`;
        }).join('')}</div>`}
      </div>`).join('') : `<p class="dica">Nenhum desafio no momento.${lider ? ' Toque em <b>＋ Novo desafio</b> para lançar um (ex.: Quinta Máxima, Semana Máxima).' : ''}</p>`;
  }
  /** Reduz a foto no próprio celular (máx. 1000 px, JPEG) antes de enviar. */
  function reduzirFoto(arquivo, max = 1000) {
    return new Promise((ok, falha) => {
      if (!arquivo || !/^image\//.test(arquivo.type)) { falha(new Error('Escolha uma imagem.')); return; }
      const img = new Image();
      const url = URL.createObjectURL(arquivo);
      img.onload = () => {
        const esc1 = Math.min(1, max / Math.max(img.width, img.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(img.width * esc1); cv.height = Math.round(img.height * esc1);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        let q = 0.82; let dados = cv.toDataURL('image/jpeg', q);
        while (dados.length > 600 * 1024 * 1.37 && q > 0.4) { q -= 0.1; dados = cv.toDataURL('image/jpeg', q); }
        ok(dados);
      };
      img.onerror = () => { URL.revokeObjectURL(url); falha(new Error('Não consegui abrir essa imagem.')); };
      img.src = url;
    });
  }
  let fotosNovas = {}; // lugar -> dataURL
  const NOME_CAT = { vendas: 'Campeão de vendas', qtdVendas: 'Mais vendas', ofertas: 'Mais ofertas', horas: 'Mais horas trabalhadas', conversao: 'Melhor conversão' };
  function limparFotosForm() { fotosNovas = {}; $$('#formDesafio .premio-linha img').forEach((im) => { im.hidden = true; im.src = ''; }); }
  function atualizarCatPremio() {
    const sel = $('#selPremioCat'); const atual = sel.value;
    const cats = [...$('#formDesafio').querySelectorAll('[name=categorias]:checked')].map((x) => x.value);
    sel.innerHTML = cats.map((c) => `<option value="${c}">${ICONE_CAT[c]} ${NOME_CAT[c]}</option>`).join('');
    if (cats.includes(atual)) sel.value = atual;
  }
  $$('#formDesafio [name=categorias]').forEach((x) => (x.onchange = atualizarCatPremio));
  $$('#formDesafio [data-foto-lugar]').forEach((inp) => (inp.onchange = async (e) => {
    const lugar = e.target.dataset.fotoLugar;
    try {
      fotosNovas[lugar] = await reduzirFoto(e.target.files[0]);
      const im = e.target.closest('.premio-linha').querySelector('img'); im.src = fotosNovas[lugar]; im.hidden = false;
    } catch (err) { toast(err.message); }
    e.target.value = '';
  }));
  let desafioDaFoto = null; let lugarDaFoto = null;
  $('#fotoTrocar').onchange = async (e) => {
    const arq = e.target.files[0]; e.target.value = '';
    if (!arq || !desafioDaFoto) return;
    try { toast('Enviando a foto…'); await post(`/api/desafios/${desafioDaFoto}/foto`, { lugar: lugarDaFoto, foto: await reduzirFoto(arq) }); toast('📷 Foto do prêmio atualizada.'); }
    catch (err) { toast(err.message); }
  };
  const abrirFormDesafio = (abrir) => { $('#formDesafio').hidden = !abrir; renderDesafios(); };
  $('#btnNovoDesafio').onclick = () => { const f = $('#formDesafio'); f.reset(); limparFotosForm(); atualizarCatPremio(); f.inicio.value = S.hoje; f.fim.value = S.hoje; abrirFormDesafio(true); f.nome.focus(); };
  $('#btnCancelarDesafio').onclick = () => abrirFormDesafio(false);
  $$('#formDesafio [data-modelo]').forEach((b) => (b.onclick = () => {
    const f = $('#formDesafio');
    const dow = new Date(`${S.hoje}T12:00:00Z`).getUTCDay();
    const NOMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
    f.inicio.value = S.hoje;
    if (b.dataset.modelo === 'dia') { f.fim.value = S.hoje; f.nome.value = `${NOMES[dow]} Máxima`; }
    else { const sexta = new Date(`${S.hoje}T12:00:00Z`); sexta.setUTCDate(sexta.getUTCDate() + Math.max(0, 5 - dow)); f.fim.value = sexta.toISOString().slice(0, 10); f.nome.value = 'Semana Máxima'; }
  }));
  $('#formDesafio').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const premios = [1, 2, 3].map((l) => ({ lugar: l, texto: f[`premio${l}`].value, ...(fotosNovas[l] ? { foto: fotosNovas[l] } : {}) })).filter((p) => p.texto.trim() || p.foto);
    const corpo = { nome: f.nome.value, inicio: f.inicio.value, fim: f.fim.value, premios, premioCategoria: f.premioCategoria.value, categorias: [...f.querySelectorAll('[name=categorias]:checked')].map((x) => x.value) };
    if (premios.some((p) => p.foto)) toast('Enviando as fotos…');
    const btn = f.querySelector('button.primario'); btn.disabled = true;
    try { await post('/api/desafios', corpo); limparFotosForm(); toast(`🔥 Desafio lançado: ${corpo.nome}!`); abrirFormDesafio(false); }
    catch (err) { toast(err.message); }
    finally { btn.disabled = false; }
  };
  document.addEventListener('click', async (e) => {
    const vf = e.target.closest('[data-ver-foto]');
    if (vf) { $('#fotoGrande').src = vf.dataset.verFoto; $('#dlgFoto').showModal(); return; }
    const tf = e.target.closest('[data-foto-desafio]');
    if (tf) { desafioDaFoto = tf.dataset.fotoDesafio; lugarDaFoto = tf.dataset.lugar; $('#fotoTrocar').click(); return; }
    const b = e.target.closest('[data-remover-desafio]');
    if (!b) return;
    if (!confirm(`Remover o desafio "${b.dataset.nome}"? O placar dele some para todos.`)) return;
    try { await post(`/api/desafios/${b.dataset.removerDesafio}/remover`); toast('Desafio removido.'); } catch (err) { toast(err.message); }
  });

  function renderRanking() {
    renderDesafios();
    const bolsa = modoRanking === 'bolsa';
    const fs = $('#filtroSegmento');
    if (fs.options.length !== S.segmentos.length + 1) {
      fs.innerHTML = '<option value="">Todos os segmentos</option>' + S.segmentos.map((s) => `<option>${esc(s)}</option>`).join('');
      fs.value = filtroSeg;
    }
    const base = bolsa ? S.rankingBolsa : modoRanking === 'hoje' ? S.rankingHoje : S.rankingCampanha;
    const rk = (filtroSeg ? base.filter((r) => r.segmento === filtroSeg) : base).map((r, i) => ({ ...r, pos: i + 1 }));
    $('#criterioRanking').textContent = bolsa
      ? '🎓 Ranking da bolsa: quanto cada colportor já fez da própria meta, pelo preço colportor (valor de compra).'
      : '🏆 Pódio e premiação: pelo valor de venda ao público.';
    // valor principal de cada linha conforme o critério
    const principal = (r) => (bolsa ? (r.pct ?? 0) : r.valorPublico);
    const temValor = (r) => (bolsa ? r.pct != null && r.realizado > 0 : r.valorPublico > 0);
    const pct1 = (v) => `${(v * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
    const rotulo = (r) => (bolsa ? (r.pct != null ? pct1(r.pct) : 'sem meta') : brl(r.valorPublico));

    const top = rk.slice(0, 3);
    const medalha = ['🥇', '🥈', '🥉'];
    const ordem = [1, 0, 2].map((i) => top[i]).filter(Boolean);
    $('#podio').innerHTML = rk.length ? ordem.map((r) => `
      <div class="degrau p${r.pos}">
        <div class="medalha">${temValor(r) ? medalha[r.pos - 1] : ''}</div>
        <div class="nome">${temValor(r) ? esc(nomeSobrenome(r.nome)) : '—'}</div>
        <div class="v">${temValor(r) ? rotulo(r) : 'lugar vago'}</div>
        <div class="bloco">${r.pos}</div>
      </div>`).join('') : '<p class="vazio" style="grid-column:1/-1">O pódio aparece quando houver colportores cadastrados.</p>';

    const max = Math.max(bolsa ? 1 : 0.01, ...rk.map(principal));
    $('#listaRanking').innerHTML = rk.filter((r) => !(r.pos <= 3 && temValor(r))).map((r) => {
      const detalhe = S.soColportor
        ? (bolsa ? (r.pct != null ? 'da própria meta' : 'ainda não definiu a meta') : `${r.segmento ? `${esc(r.segmento)} · ` : ''}${r.vendas} vendas`)
        : bolsa
        ? (r.pct != null
          ? `${brl(r.realizado)} de ${brl(r.meta)} (colportor)${r.tipo === 'bolsa' ? ` · bolsa ${esc(r.curso)}${r.faculdade ? ` (${esc(r.faculdade)})` : ''}` : ' · meta própria'}${r.ate ? ` · até ${dataBr(r.ate)}` : ''}`
          : `${brl(r.realizado)} (colportor) · ainda não definiu a meta`)
        : `${esc(r.regiao)}${r.segmento ? ` · ${esc(r.segmento)}` : ''} · ${r.vendas} vendas · colportor ${brl(r.valor)}`;
      return `
      <li class="${r.colportorId === eu?.colportor?.id ? 'sou-eu' : ''}">
        <span class="pos">${r.pos}º</span>
        <div><b>${esc(r.nome)}</b> <span class="dica">· ${detalhe}</span>
          <div class="barra-r" style="width:${Math.min(100, (principal(r) / max) * 100)}%"></div></div>
        <span class="v">${rotulo(r)}</span>
      </li>`;
    }).join('');
  }

  const metaDe = (id) => S.colportores.find((c) => c.id === id)?.meta;

  function renderMapa() {
    const ordem = [...S.colportores].sort((a, b) => b.hoje.valorPublico - a.hoje.valorPublico);
    if ($('#listaMapa')) $('#listaMapa').innerHTML = ordem.map((c) => `
      <li><div><b>${esc(c.regiao)}</b><small>${esc(c.nome)}</small></div>
      <div style="text-align:right"><b>${brl0(c.hoje.valorPublico)}</b><small>${c.hoje.vendas} vendas hoje · ao público</small></div></li>`).join('');
    if (aba !== 'mapa') return;
    if (typeof L === 'undefined') {
      $('#mapa').innerHTML = '<p class="mapa-fallback">Mapa indisponível sem internet. A lista ao lado continua atualizando em tempo real.</p>';
      return;
    }
    if (!mapa) {
      mapa = L.map('mapa', { scrollWheelZoom: false });
      camadaMapa = camadaDoTema().addTo(mapa);
      // nomes só com o mapa mais perto (no mapa afastado ficam só os bonecos)
      const ajustarNomes = () => {
        $('#mapa').classList.toggle('mapa-longe', mapa.getZoom() < 10);
        $('#mapa').classList.toggle('mapa-medio', mapa.getZoom() < 13); // nomes dos bairros só bem de perto
      };
      mapa.on('zoomend', ajustarNomes);
      setTimeout(ajustarNomes, 0);
      // abre enquadrado na sede e no que fica até ~60 km dela (Fortaleza e arredores); afastando, aparecem as demais cidades
      const sedeIni = S.locais.find((l) => l.tipo === 'sede');
      const perto = (p) => !sedeIni || km(sedeIni, p) <= 60;
      const pontos = [...S.colportores, ...S.locais].filter(perto).map((c) => [c.lat, c.lng]);
      if (pontos.length) mapa.fitBounds(pontos, { padding: [50, 50], maxZoom: 10 });
      else mapa.setView([-6.36, -39.3], 8);
    }
    atualizarMarcadores();
  }

  function renderMeta() {
    const m = S.meta;
    if (!m.metaValor) {
      $('#metaTitulo').textContent = 'Meta da campanha';
      $('#legendaMeta').innerHTML = '<span>A meta da equipe é a soma das metas individuais. Ainda nenhum colportor definiu a sua meta (painel do colportor → <b>Minha meta</b>).</span>';
      $('#barraReal').style.width = '0'; $('#barraProj').style.width = '0';
      $('#kpisMeta').innerHTML = ''; $('#graficoMeta').innerHTML = '';
      return;
    }
    const nCol = `${m.comMeta} colportor${m.comMeta === 1 ? '' : 'es'}`;
    $('#metaTitulo').textContent = m.origemMeta === 'soma'
      ? `Meta da campanha — ${brl0(m.metaValor)} (soma das metas de ${nCol})`
      : `Meta da equipe — ${brl0(m.metaValor)} (preço colportor)`;
    $('#barraReal').style.width = `${Math.min(100, m.pct * 100)}%`;
    $('#barraProj').style.width = `${Math.min(100, m.projecaoPct * 100)}%`;
    $('#legendaMeta').innerHTML = `
      <span>Realizado <b>${brl(m.realizado)}</b> colportor (${pct(m.pct)}) · ${brl(m.realizadoPublico)} público</span>
      ${m.origemMeta === 'fixa' ? `<span>Soma das metas dos colportores <b>${m.somaMetas ? brl0(m.somaMetas) : '—'}</b>${m.somaMetas ? ` (${pct(m.pctSoma)} · ${nCol})` : ' (nenhum colportor definiu ainda)'}</span>` : ''}`;
    const atinge = m.projecao >= m.metaValor;
    const dif = m.pct - m.esperadoPct;
    kpis($('#kpisMeta'), [
      ['Dias de campanha', `${m.diasDecorridos} de ${m.diasTotais}`, `faltam ${m.diasRestantes} dias de trabalho · até ${dataBr(m.fim || S.campanha.fim)}`, { cor: 'azul', ico: '📅' }],
      ['Como estamos', dif >= 0 ? `▲ ${pct(dif)}` : `▼ ${pct(-dif)}`, `${dif >= 0 ? 'adiantados' : 'atrasados'} · esperado hoje ${pct(m.esperadoPct)}`, { cor: dif >= 0 ? 'verde' : 'vermelho', ico: dif >= 0 ? '🚀' : '⚠️' }],
      ['Ritmo atual', `${brl0(m.ritmoDiario)}/dia`, `${brl0(m.ritmoDiario / Math.max(1, m.colportores))} por colportor/dia`, { cor: 'teal', ico: '⚡' }],
      ['Necessário', `${brl0(m.necessarioPorDia)}/dia`, `${brl0(m.necessarioPorColportorDia)} por colportor/dia`, { cor: 'laranja', ico: '📌' }],
      ['Projeção', brl0(m.projecao), atinge ? 'bate a meta ✅' : `${brl0(m.metaValor - m.projecao)} abaixo da meta`, { cor: atinge ? 'verde' : 'rosa', ico: '🔮' }],
      ['Média por colportor', brl0(m.mediaPorColportor), `meta por colportor ${brl0(m.metaPorColportor)}`, { cor: 'roxo', ico: '👥' }],
    ]);
    const box = $('#graficoMeta');
    box.innerHTML = grafico(m, Math.max(320, Math.round(box.clientWidth || 800)));
  }

  /** Acumulado × meta: área do realizado, ritmo ideal até a meta, projeção e marcos de mês. */
  function grafico(m, W = 800) {
    const pequeno = W < 560;
    const H = pequeno ? 260 : 320; const pl = pequeno ? 46 : 60; const pr = pequeno ? 12 : 20; const pt = 22; const pb = 34;
    const css = (v, d) => getComputedStyle(document.documentElement).getPropertyValue(v).trim() || d;
    const cReal = css('--c-azul', '#0ea5e9'); const cMeta = css('--c-verde', '#10b981'); const cProj = css('--c-laranja', '#f59e0b');
    const linha = css('--line', '#333'); const muted = css('--muted', '#999'); const txt = css('--text', '#fff');
    const total = m.diasCal || m.diasTotais; // eixo em dias de calendário
    const bruto = Math.max(m.metaValor, m.projecao, m.realizado) * 1.08;
    const mag = 10 ** Math.floor(Math.log10(bruto / 4)); const passo = Math.ceil(bruto / 4 / mag) * mag; const ymax = passo * 4;
    const x = (i) => pl + (i / Math.max(1, total - 1)) * (W - pl - pr);
    const y = (v) => pt + (1 - v / ymax) * (H - pt - pb);
    const curto = (v) => (v >= 1000 ? `${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mil` : Math.round(v).toLocaleString('pt-BR'));
    const ini = m.inicio || S.campanha.inicio;
    const diaI = (i) => new Date(Date.parse(ini + 'T12:00:00Z') + i * 864e5).toISOString().slice(0, 10);
    // ritmo ideal: cresce só nos dias de trabalho (sábado fica plano)
    let acc = 0; const porDiaTrab = m.metaValor / Math.max(1, m.diasTotais); const ideal = [];
    for (let i = 0; i < total; i++) { if (new Date(diaI(i) + 'T12:00:00Z').getUTCDay() !== 6) acc += porDiaTrab; ideal.push(acc); }
    const pIdeal = ideal.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const ult = m.porDia.length - 1; const ultV = m.porDia[ult]?.acumulado || 0;
    const pReal = m.porDia.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d.acumulado).toFixed(1)}`).join(' ');
    const area = m.porDia.length ? `${pReal} L${x(ult).toFixed(1)},${y(0)} L${x(0)},${y(0)} Z` : '';
    const meses = []; for (let i = 1; i < total; i++) if (diaI(i).slice(8) === '01') meses.push(i);
    const nomeMes = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
    const idealHoje = ideal[ult] || 0;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Vendas acumuladas comparadas à meta">
      <defs><linearGradient id="gArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${cReal}" stop-opacity=".45"/><stop offset="1" stop-color="${cReal}" stop-opacity="0.02"/></linearGradient></defs>
      ${[0, 1, 2, 3, 4].map((k) => `<line x1="${pl}" x2="${W - pr}" y1="${y(k * passo)}" y2="${y(k * passo)}" stroke="${linha}" ${k ? 'stroke-dasharray="3 5"' : ''}/><text x="${pl - 8}" y="${y(k * passo) + 4}" text-anchor="end" fill="${muted}" font-size="11">${curto(k * passo)}</text>`).join('')}
      ${meses.map((i) => `<line x1="${x(i)}" x2="${x(i)}" y1="${pt}" y2="${y(0)}" stroke="${linha}" stroke-dasharray="2 6"/><text x="${x(i) + 4}" y="${pt + 10}" fill="${muted}" font-size="11" font-weight="700">${nomeMes(diaI(i))}</text>`).join('')}
      <line x1="${pl}" x2="${W - pr}" y1="${y(m.metaValor)}" y2="${y(m.metaValor)}" stroke="${cMeta}" stroke-width="1.5" opacity=".6"/>
      <text x="${W - pr}" y="${y(m.metaValor) - 7}" text-anchor="end" fill="${cMeta}" font-size="12" font-weight="800">🎯 meta ${brl0(m.metaValor)}</text>
      <path d="${pIdeal}" fill="none" stroke="${cMeta}" stroke-width="2" stroke-dasharray="7 5"/>
      <path d="${area}" fill="url(#gArea)"/>
      <path d="${pReal}" fill="none" stroke="${cReal}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>
      <line x1="${x(ult)}" y1="${y(ultV)}" x2="${x(total - 1)}" y2="${y(m.projecao)}" stroke="${cProj}" stroke-dasharray="5 5" stroke-width="2.5"/>
      <circle cx="${x(total - 1)}" cy="${y(m.projecao)}" r="4.5" fill="${cProj}"/>
      <text x="${x(total - 1) - 8}" y="${y(m.projecao) + (m.projecao > m.metaValor ? -10 : 18)}" text-anchor="end" fill="${cProj}" font-size="12" font-weight="800">projeção ${brl0(m.projecao)}</text>
      <line x1="${x(ult)}" x2="${x(ult)}" y1="${pt}" y2="${y(0)}" stroke="${txt}" opacity=".25"/>
      <circle cx="${x(ult)}" cy="${y(idealHoje)}" r="4" fill="none" stroke="${cMeta}" stroke-width="2"/>
      <circle cx="${x(ult)}" cy="${y(ultV)}" r="6" fill="${cReal}" stroke="${css('--card', '#111')}" stroke-width="2"/>
      <text x="${x(ult) + 10}" y="${y(ultV) - 8}" fill="${txt}" font-size="13" font-weight="800">${brl0(ultV)}</text>
      <text x="${pl}" y="${H - 10}" fill="${muted}" font-size="11">${dataBr(ini).slice(0, 5)}</text>
      <text x="${x(ult)}" y="${H - 10}" text-anchor="middle" fill="${txt}" font-size="11" font-weight="800">hoje</text>
      <text x="${W - pr}" y="${H - 10}" text-anchor="end" fill="${muted}" font-size="11">${dataBr(m.fim || S.campanha.fim).slice(0, 5)}</text>
    </svg>
    <div class="legenda-graf"><span><i style="background:${cReal}"></i>Realizado (compra)</span><span><i style="background:${cMeta}"></i>Ritmo ideal até a meta</span><span><i style="background:${cProj}"></i>Projeção no ritmo atual</span></div>`;
  }

  // ---------- Abas ----------
  function mostrarAba(nome) {
    aba = nome;
    store.set('aba', nome);
    history.replaceState(null, '', `#${nome}`);
    $$('.menu-itens [data-aba]').forEach((b) => b.classList.toggle('ativa', b.dataset.aba === nome));
    $('#tituloPagina').textContent = TITULOS[nome] || 'Inabaláveis';
    fecharMenu();
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
    document.dispatchEvent(new CustomEvent('inab:aba', { detail: nome }));
    $$('.aba').forEach((s) => s.classList.toggle('ativa', s.id === `aba-${nome}`));
    if (S) render();
    if (mapa) setTimeout(() => mapa.invalidateSize(), 50);
  }
  $$('.menu-itens [data-aba]').forEach((b) => (b.onclick = () => mostrarAba(b.dataset.aba)));

  // ---------- Tema claro / escuro ----------
  let camadaMapa = null;
  const temaAtual = () => (document.documentElement.dataset.tema === 'claro' ? 'claro' : 'escuro');
  function camadaDoTema() {
    // OpenStreetMap (gratuito, sem chave). No tema escuro, o CSS escurece os blocos do mapa.
    return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    });
  }
  function aplicarTema(tema) {
    if (tema === 'claro') document.documentElement.dataset.tema = 'claro';
    else delete document.documentElement.dataset.tema;
    store.set('tema', tema);
    $('#btnTema').textContent = tema === 'claro' ? '🌙' : '☀️';
    $('#btnTema').setAttribute('aria-label', tema === 'claro' ? 'Usar tema escuro' : 'Usar tema claro');
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', tema === 'claro' ? '#f4f8fc' : '#06101f');
    if (mapa && camadaMapa) { mapa.removeLayer(camadaMapa); camadaMapa = camadaDoTema().addTo(mapa); }
    if (S) { render(); document.dispatchEvent(new CustomEvent('inab:estado', { detail: S })); }
  }
  $('#btnTema').onclick = () => aplicarTema(temaAtual() === 'claro' ? 'escuro' : 'claro');
  aplicarTema(temaAtual());

  // ---------- Menu sanduíche ----------
  function abrirMenu() {
    $('#menu').classList.add('aberto');
    $('#menu').setAttribute('aria-hidden', 'false');
    $('#menuFundo').hidden = false;
    requestAnimationFrame(() => $('#menuFundo').classList.add('visivel'));
    $('#btnMenu').setAttribute('aria-expanded', 'true');
    document.body.classList.add('sem-rolagem');
    setTimeout(() => $('.menu-itens .ativa')?.focus(), 200);
  }
  function fecharMenu() {
    if (!$('#menu').classList.contains('aberto')) return;
    $('#menu').classList.remove('aberto');
    $('#menu').setAttribute('aria-hidden', 'true');
    $('#menuFundo').classList.remove('visivel');
    setTimeout(() => { $('#menuFundo').hidden = true; }, 250);
    $('#btnMenu').setAttribute('aria-expanded', 'false');
    document.body.classList.remove('sem-rolagem');
  }
  $('#btnMenu').onclick = abrirMenu;
  $('#btnFecharMenu').onclick = fecharMenu;
  $('#menuFundo').onclick = fecharMenu;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') fecharMenu(); });
  // deslizar para a esquerda fecha o menu no celular
  let toqueX = null;
  $('#menu').addEventListener('touchstart', (e) => { toqueX = e.touches[0].clientX; }, { passive: true });
  $('#menu').addEventListener('touchend', (e) => { if (toqueX !== null && toqueX - e.changedTouches[0].clientX > 60) fecharMenu(); toqueX = null; });

  $('#filtroSegmento').onchange = (e) => { filtroSeg = e.target.value; renderRanking(); };
  $('#segRanking').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    modoRanking = b.dataset.r;
    $$('#segRanking button').forEach((x) => x.classList.toggle('ativo', x === b));
    renderRanking();
  };

  $('#selColportor').onchange = (e) => {
    colportorId = e.target.value;
    store.set('colportor', colportorId);
    editandoMeta = false;
    $('#formMeta').dataset.para = '';
    botoesChat = ['minhas vendas', 'produtos', 'ajuda'];
    ultimoEnvio = null;
    $('#btnReenviar').disabled = true;
    render();
  };

  document.addEventListener('click', (e) => {
    const d = e.target.closest('[data-desfazer]');
    if (d) { d.disabled = true; desfazer(d.dataset.desfazer); }
    const c = e.target.closest('[data-chat]');
    if (c) enviarChat(c.dataset.chat);
    const ir = e.target.closest('[data-ir]');
    if (ir) mostrarAba(ir.dataset.ir);
  });

  // ---------- Nova venda ----------
  const dlg = $('#dlgVenda');
  function atualizarTotal() {
    const p = S.produtos.find((x) => x.id === $('#fProduto').value);
    const q = Number($('#fQtd').value) || 0;
    const tabela = p ? (p.precoPublico ?? p.preco) * q : 0;
    const vf = paraNumero($('#fValorFinal').value);
    const dif = vf ? vf - tabela : 0;
    $('#fValorFinal').placeholder = p ? `tabela ${brl(tabela)}` : '';
    const compra = p ? p.preco * q : 0;
    const parc = document.querySelector('input[name=pag]:checked')?.value === PARCELADO;
    $('#fParcBox').hidden = !parc;
    if (parc && p) {
      const ent = paraNumero($('#fEntrada').value);
      $('#fEntrada').placeholder = `mínimo ${brl(compra)}`;
      const falta = (vf || tabela) - ent;
      $('#fParcInfo')?.remove();
      const np = Math.max(1, Number($('#fParcelas').value) || 1);
      if (ent) $('#fParcBox').insertAdjacentHTML('beforeend', ent + 0.005 < compra
        ? `<p id="fParcInfo" class="parc-info ruim">⚠️ A entrada não cobre a compra (${brl(compra)}). O que não está pago vai para Pedidos.</p>`
        : `<p id="fParcInfo" class="parc-info bom">${falta > 0.005 ? `📅 Fica a receber <b>${brl(falta)}</b> em ${np}x de ${brl(falta / np)}` : '✅ A entrada paga tudo'}</p>`);
    }
    $('#fTotal').innerHTML = p ? `Compra (conta para a meta): <b>${brl(compra)}</b> · ${p.semDizimo ? '🎁 brinde, sem dízimo' : `dízimo ${brl(dizimoDe(compra))}`} · ao público ${brl(tabela)}${vf && Math.abs(dif) >= 0.01 ? `<br><span class="acima"${dif < 0 ? ' style="color:var(--c-vermelho)"' : ''}>${dif > 0 ? '＋' : '−'}${brl(Math.abs(dif))} ${dif > 0 ? 'acima' : 'abaixo'} da tabela · crédito seu</span>` : ''}` : '';
  }
  $('#btnNovaVenda').onclick = () => {
    if (!S) return;
    const c = S.colportores.find((x) => x.id === colportorId);
    $('#dlgColportor').textContent = c ? `${c.nome} · ${c.regiao}` : '';
    const grupos = {};
    for (const p of S.produtos.filter((x) => !x.indisponivel)) (grupos[p.grupo || 'Produtos'] = grupos[p.grupo || 'Produtos'] || []).push(p);
    const ordem = Object.keys(grupos).sort((a, b) => (b === 'Livros') - (a === 'Livros'));   // livros primeiro
    $('#fProduto').innerHTML = ordem.map((g) => `<optgroup label="${esc(g)}">${grupos[g].map((p) =>
      `<option value="${p.id}">${esc(p.nomeCurto || p.nome)} — ${brl(p.preco)}${p.precoPublico && p.precoPublico !== p.preco ? ` (público ${brl(p.precoPublico)})` : ''}</option>`).join('')}</optgroup>`).join('');
    $('#fQtd').value = 1;
    $('#fValorFinal').value = '';
    $('#fDia').value = S.hoje; $('#fDia').max = S.hoje; $('#fDia').min = S.campanha?.inicio || '';
    $('#fDiaDica').hidden = true;
    $('#fPagamento').innerHTML = opcoesPag('pag');
    for (const id of ['#fEntrada', '#fCliente', '#fTelCliente']) $(id).value = '';
    $('#fParcelas').value = 1;
    $('#btnSalvar').disabled = false;
    $('#formVenda').dataset.chave = uuid();   // uma chave por venda: cliques repetidos não duplicam
    atualizarTotal();
    dlg.showModal();
  };
  const paraNumero = (t) => { const s = String(t || '').replace(/[^\d,.]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'); const n = Number(s); return s && Number.isFinite(n) && n > 0 ? n : 0; };
  $('#fValorFinal').oninput = atualizarTotal;
  $('#fPagamento').onchange = atualizarTotal;
  $('#fEntrada').oninput = atualizarTotal;
  $('#fParcelas').oninput = atualizarTotal;
  $('#fProduto').onchange = atualizarTotal;
  $('#fQtd').oninput = atualizarTotal;
  $('#fDia').onchange = () => { $('#fDiaDica').hidden = !$('#fDia').value || $('#fDia').value === S.hoje; };
  $('#btnCancelar').onclick = () => dlg.close();
  $('#formVenda').onsubmit = async (e) => {
    e.preventDefault();
    const pagamento = document.querySelector('input[name=pag]:checked')?.value;
    const parc = pagamento === PARCELADO;
    if (parc) {
      const p = S.produtos.find((x) => x.id === $('#fProduto').value);
      const compra = p ? p.preco * (Number($('#fQtd').value) || 1) : 0;
      if (paraNumero($('#fEntrada').value) + 0.005 < compra) { toast(`A entrada precisa cobrir o preço de compra (${brl(compra)}). O que não está pago, anote em Pedidos.`); return; }
      if (!$('#fCliente').value.trim()) { toast('Informe o nome do cliente do parcelado.'); $('#fCliente').focus(); return; }
    }
    $('#btnSalvar').disabled = true;
    try {
      const r = await post('/api/vendas', {
        colportorId, produtoId: $('#fProduto').value, qtd: Number($('#fQtd').value),
        pagamento, chave: $('#formVenda').dataset.chave,
        ...(parc ? { entrada: paraNumero($('#fEntrada').value), parcelas: Number($('#fParcelas').value) || 1, cliente: $('#fCliente').value.trim(), telefone: $('#fTelCliente').value.trim() } : {}),
        ...($('#fDia').value && $('#fDia').value !== S.hoje ? { dia: $('#fDia').value } : {}),
        ...(paraNumero($('#fValorFinal').value) ? { valorFinal: paraNumero($('#fValorFinal').value) } : {}),
      });
      dlg.close();
      if (r.duplicada) return;   // envio repetido da mesma venda: já registrada, não avisa de novo
      const dataTxt = r.venda.dia !== S.hoje ? ` (dia ${r.venda.dia.slice(8, 10)}/${r.venda.dia.slice(5, 7)})` : '';
      toast(`✅ Venda registrada${dataTxt}: ${r.resumo}${r.conta?.pendente ? ` · a receber de ${r.conta.cliente}: ${brl(r.conta.pendente)}` : ''}`, { acao: 'Desfazer', onAcao: () => desfazer(r.venda.id), ms: 10000 });
    } catch (err) {
      $('#btnSalvar').disabled = false;
      toast(err.message);
    }
  };

  // ---------- Meu saldo (dízimo, lucro e a receber no campo) ----------
  const diaBr = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  function renderSaldo(c) {
    const f = c?.financeiro;
    $('#cardSaldo').hidden = !f;
    if (!f) return;
    $('#saldoHero').innerHTML = `
      <div class="sh-rot">✨ Meu lucro na campanha</div>
      <div class="sh-val">${brl(f.lucro)}</div>
      <div class="sh-sub">já descontados a compra e o dízimo de 10% (<b>${brl(f.dizimo)}</b>)</div>
      ${f.aReceber || c.campanha?.credito ? `<div class="hero-chips">${c.campanha?.credito ? `<span class="ch-credito">${c.campanha.credito > 0 ? '⬆️ Crédito acima da tabela' : '⬇️ Abaixo da tabela'} <b>${c.campanha.credito > 0 ? '＋' : '−'}${brl(Math.abs(c.campanha.credito))}</b> · já no lucro, fora da meta</span>` : ''}${f.aReceber ? `<span class="ch-laranja">📅 A receber no campo <b>${brl(f.aReceber)}</b></span><span>🔮 Lucro previsto <b>${brl(f.lucroPrevisto)}</b></span>` : ''}</div>` : ''}`;
    // para onde vai o dinheiro das vendas: compra (SELS) · dízimo · lucro · a receber
    const total = f.recebido + f.aReceber;
    const parte = (v) => (total > 0 ? Math.max(0, (v / total) * 100) : 0);
    $('#saldoFluxo').innerHTML = total > 0 ? `
      <div class="fluxo-barra" role="img" aria-label="Divisão do valor das vendas">
        <i class="fx-compra" style="width:${parte(f.compra)}%"></i><i class="fx-dizimo" style="width:${parte(f.dizimo)}%"></i><i class="fx-lucro" style="width:${parte(Math.max(0, f.lucro))}%"></i><i class="fx-receber" style="width:${parte(f.aReceber)}%"></i>
      </div>
      <div class="fluxo-leg">
        <span><i style="background:var(--c-azul)"></i>Compra (SELS)</span>
        <span><i style="background:var(--c-roxo)"></i>Dízimo</span>
        <span><i style="background:var(--c-verde)"></i>Lucro</span>
        ${f.aReceber ? `<span><i style="background:var(--c-laranja)"></i>A receber</span>` : ''}
      </div>` : '';
    // compra e recebido já aparecem em "Minha meta" e no destaque acima: aqui só o que é novo
    $('#saldoTiles').innerHTML = [
      tile('roxo', '🏦', 'Depósito no SELS', brl(f.deposito), 'compra + dízimo de 10%'),
      tile('rosa', '📦', 'Pedidos', `${f.pedidos.qtd}`, f.pedidos.qtd ? `<b>${brl(f.pedidos.compra)}</b> de compra · fora da meta` : 'nenhum pedido aberto'),
    ].join('');
    $('#saldoContas').innerHTML = f.contas?.length ? `<div class="contas-lista"><div class="contas-titulo">📅 A receber no campo · ${f.contas.length} cliente${f.contas.length === 1 ? '' : 's'}</div>${f.contas.map((s) => `
      <div class="conta-item">
        <div class="conta-av">${esc(iniciaisDe(s.cliente))}</div>
        <div class="desc"><b>${esc(s.cliente)}</b>${s.telefone ? ` · <span class="dica">${esc(s.telefone)}</span>` : ''}<small>${esc(s.itens.join(', '))} · desde ${diaBr(s.dia)}</small>
          <div class="conta-prog" title="já pagou ${brl(s.recebido)} de ${brl(s.total)}"><i style="width:${Math.min(100, (s.recebido / (s.total || 1)) * 100)}%"></i></div>
          <small>pagou ${brl(s.recebido)} de ${brl(s.total)}</small></div>
        <div class="conta-lado"><span class="val">${brl(s.pendente)}<small> · ${s.parcelasRestantes}x de ${brl(s.valorParcela)}</small></span>
          <button class="btn pequeno btn-verde" data-receber="${s.id}">💵 Recebi</button></div>
      </div>`).join('')}</div>` : '';
  }
  const dlgReceb = $('#dlgReceb');
  function abrirRecebimento(contaId = '') {
    const c = S.colportores.find((x) => x.id === colportorId);
    const contas = c?.financeiro?.contas || [];
    $('#rConta').innerHTML = contas.map((s) => `<option value="${s.id}">${esc(s.cliente)} — falta ${brl(s.pendente)}</option>`).join('') + '<option value="">Outra venda anterior (só crédito)</option>';
    $('#rConta').value = contaId || (contas[0]?.id ?? '');
    $('#rCliente').value = ''; $('#rValor').value = '';
    $('#formReceb').dataset.chave = uuid();
    $('#rSalvar').disabled = false;
    atualizarReceb();
    dlgReceb.showModal();
  }
  function atualizarReceb() {
    const c = S.colportores.find((x) => x.id === colportorId);
    const s = (c?.financeiro?.contas || []).find((x) => x.id === $('#rConta').value);
    $('#rClienteLbl').hidden = Boolean(s);
    $('#rValor').placeholder = s ? `parcela ${brl(s.valorParcela)}` : '';
    $('#rInfo').innerHTML = s ? `${esc(s.cliente)} deve <b>${brl(s.pendente)}</b> (${s.parcelasRestantes}x de ${brl(s.valorParcela)}).` : 'Crédito de uma venda que já foi registrada antes.';
  }
  $('#rConta').onchange = atualizarReceb;
  $('#btnRecebimento').onclick = () => abrirRecebimento();
  $('#formReceb').onsubmit = async (e) => {
    e.preventDefault();
    const contaId = $('#rConta').value || null;
    if (!contaId && !$('#rCliente').value.trim()) { toast('Informe de quem você recebeu.'); return; }
    $('#rSalvar').disabled = true;
    try {
      const r = await post('/api/recebimentos', { colportorId, contaId, cliente: $('#rCliente').value.trim(), valor: paraNumero($('#rValor').value), chave: $('#formReceb').dataset.chave });
      dlgReceb.close();
      const id = r.recebimento.id;
      toast(`✅ Recebimento: ${brl(r.recebimento.valor)} de ${r.recebimento.cliente}${r.conta ? (r.conta.pendente > 0 ? ` · falta ${brl(r.conta.pendente)}` : ' · quitado! 🎉') : ''} (não conta para a meta)`, {
        acao: 'Desfazer', ms: 10000,
        onAcao: async () => { try { await post(`/api/recebimentos/${id}/desfazer`); toast('↩️ Recebimento desfeito.'); } catch (err) { toast(err.message); } },
      });
    } catch (err) { $('#rSalvar').disabled = false; toast(err.message); }
  };

  // ---------- Pedidos (projeção de compra: não contam para a meta) ----------
  function pedidosVisiveis() {
    if (soColportor()) return S.colportores[0]?.financeiro?.listaPedidos || [];
    return S.financeiro?.pedidos || [];
  }
  function renderPedidos() {
    const gestao = !soColportor();
    const lista = pedidosVisiveis();
    const compra = lista.reduce((s, p) => s + p.compra, 0);
    const publico = lista.reduce((s, p) => s + p.publico, 0);
    const semana = lista.filter((p) => p.entrega <= addDias(S.hoje, 7));
    const atrasados = lista.filter((p) => p.entrega < S.hoje).length;
    const meu = S.colportores.find((x) => x.id === colportorId);
    $('#pedidosHero').innerHTML = `
      <div class="hero-topo"><span>🔮 Projeção de compra · pedidos abertos</span><span class="hero-hora">${gestao ? 'todos os colportores' : 'só você vê os seus'}</span></div>
      <div class="ph-linha"><div><div class="hero-valor">${brl(compra)}</div><div class="hero-sub">ao público ${brl(publico)} · não conta para a meta até a entrega</div></div>
        <button id="btnNovoPedido" class="btn" type="button" ${meu ? '' : 'disabled'}>＋ Novo pedido</button></div>
      <div class="hero-chips"><span>📦 ${lista.length} pedido${lista.length === 1 ? '' : 's'}</span></div>`;
    $('#btnNovoPedido').onclick = abrirNovoPedido;
    const hojeN = lista.filter((p) => p.entrega === S.hoje).length;
    kpis($('#kpisPedidos'), [
      ['Entregar hoje', String(hojeN), hojeN ? 'confira os endereços' : 'nenhuma entrega hoje', { cor: 'verde', ico: '🚚' }],
      ['Próximos 7 dias', brl(semana.reduce((s, p) => s + p.compra, 0)), `${semana.length} entrega(s) · compra`, { cor: 'teal', ico: '🗓️' }],
      gestao
        ? ['A receber no campo', brl(S.financeiro?.aReceber || 0), 'parcelados da equipe', { cor: 'laranja', ico: '📅' }]
        : ['A receber no campo', brl(meu?.financeiro?.aReceber || 0), 'seus parcelados', { cor: 'laranja', ico: '📅' }],
      ['Atrasados', String(atrasados), atrasados ? '<span class="val-ruim">entregar ou cancelar</span>' : 'tudo em dia', { cor: atrasados ? 'vermelho' : 'azul', ico: atrasados ? '⚠️' : '✅' }],
    ]);
    $('#pedidosDica').textContent = lista.length ? 'em ordem de entrega' : '';
    $('#listaPedidos').innerHTML = lista.length ? lista.map((p) => {
      const amanha = addDias(S.hoje, 1);
      const cls = p.entrega < S.hoje ? 'atrasado' : p.entrega === S.hoje ? 'hoje' : p.entrega === amanha ? 'amanha' : '';
      const quando = p.entrega < S.hoje ? 'atrasado' : p.entrega === S.hoje ? 'hoje' : p.entrega === amanha ? 'amanhã' : DIAS_SEM[new Date(`${p.entrega}T12:00:00Z`).getUTCDay()];
      const mes = new Date(`${p.entrega}T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'short', timeZone: 'UTC' }).replace('.', '');
      const chips = p.itens.map((it) => { const pr = S.produtos.find((x) => x.id === it.produtoId); return `<span>${it.qtd}× ${esc(pr?.nomeCurto || pr?.nome || '')}</span>`; }).join('');
      return `<div class="pedido-item ${cls}">
        <div class="pedido-data"><small>${quando}</small><b>${p.entrega.slice(8, 10)}</b><span>${mes}</span></div>
        <div class="pedido-info"><div class="pi-nome">${esc(p.cliente)}</div>${gestao ? `<div class="pi-colp">${esc(p.colportor)}</div>` : ''}
          <div class="ped-chips">${chips}</div>
          ${p.endereco ? `<small>📍 ${esc(p.endereco)}</small>` : ''}${p.telefone ? `<small>📞 ${esc(p.telefone)}</small>` : ''}${p.obs ? `<small>📝 ${esc(p.obs)}</small>` : ''}</div>
        <div class="pedido-acoes"><span class="val">${brl(p.compra)}<small>público ${brl(p.publico)}</small></span>
          <span class="botoes"><button class="btn pequeno btn-verde" data-entregar="${p.id}">✓ Entregue</button><button class="btn pequeno" data-cancelar-ped="${p.id}">Cancelar</button></span></div>
      </div>`;
    }).join('') : '<p class="vazio">Nenhum pedido aberto. Toque em <b>＋ Novo pedido</b> para anotar uma encomenda.</p>';
    // gestão: saldo e a receber por colportor
    $('#cardReceberEquipe').hidden = !gestao;
    if (gestao && S.financeiro) {
      const linhas = [...S.financeiro.porColportor].filter((x) => x.compra || x.aReceber || x.pedidos.qtd).sort((a, b) => b.aReceber - a.aReceber || b.compra - a.compra);
      $('#tabReceber').innerHTML = `<thead><tr><th>Colportor</th><th class="num">Compra</th><th class="num">Dízimo</th><th class="num">Recebido</th><th class="num">Lucro</th><th class="num">A receber</th><th class="num">Pedidos</th></tr></thead><tbody>${linhas.length ? linhas.map((x, i) => `<tr style="--cor:var(--c-${CORES[i % CORES.length]})"><td>${esc(x.nome)}</td><td class="num">${brl(x.compra)}</td><td class="num">${brl(x.dizimo)}</td><td class="num">${brl(x.recebido)}</td><td class="num">${brl(x.lucro)}</td><td class="num"><b>${brl(x.aReceber)}</b></td><td class="num">${x.pedidos.qtd ? `${x.pedidos.qtd} · ${brl(x.pedidos.compra)}` : '—'}</td></tr>`).join('') : '<tr><td colspan="7" class="dica">Ainda sem vendas na campanha.</td></tr>'}</tbody>`;
    }
  }
  const dlgPedido = $('#dlgPedido');
  function opcoesProdutos() {
    const grupos = {};
    for (const p of S.produtos.filter((x) => !x.indisponivel)) (grupos[p.grupo || 'Produtos'] = grupos[p.grupo || 'Produtos'] || []).push(p);
    return Object.keys(grupos).sort((a, b) => (b === 'Livros') - (a === 'Livros')).map((g) => `<optgroup label="${esc(g)}">${grupos[g].map((p) => `<option value="${p.id}">${esc(p.nomeCurto || p.nome)} — ${brl(p.preco)}</option>`).join('')}</optgroup>`).join('');
  }
  function linhaItem() {
    const div = document.createElement('div');
    div.className = 'ped-item';
    div.innerHTML = `<select required>${opcoesProdutos()}</select><input type="number" min="1" max="999" value="1" aria-label="Quantidade" /><button type="button" class="btn pequeno" aria-label="Remover">✕</button>`;
    div.querySelector('button').onclick = () => { if ($$('#pItens .ped-item').length > 1) div.remove(); totalPedido(); };
    div.querySelector('select').onchange = totalPedido;
    div.querySelector('input').oninput = totalPedido;
    $('#pItens').append(div);
  }
  const itensPedido = () => $$('#pItens .ped-item').map((d) => ({ produtoId: d.querySelector('select').value, qtd: Number(d.querySelector('input').value) || 1 }));
  function totalPedido() {
    let compra = 0; let pub = 0;
    for (const it of itensPedido()) { const p = S.produtos.find((x) => x.id === it.produtoId); if (p) { compra += p.preco * it.qtd; pub += (p.precoPublico ?? p.preco) * it.qtd; } }
    $('#pTotal').innerHTML = `🔮 Compra prevista <b>${brl(compra)}</b> · ao público ${brl(pub)}<br><small class="dica">Não conta para a meta até a entrega.</small>`;
  }
  function abrirNovoPedido() {
    if (!S) return;
    const c = S.colportores.find((x) => x.id === colportorId);
    if (!c) return;
    $('#pColportor').textContent = soColportor() ? '' : `Pedido de ${c.nome} (troque o colportor na aba Colportor)`;
    for (const id of ['#pCliente', '#pTelefone', '#pEndereco', '#pObs']) $(id).value = '';
    $('#pEntrega').min = S.hoje; $('#pEntrega').value = addDias(S.hoje, 1);
    $('#pItens').innerHTML = ''; linhaItem(); totalPedido();
    $('#formPedido').dataset.chave = uuid();
    $('#pSalvar').disabled = false;
    dlgPedido.showModal();
  }
  $('#pMaisItem').onclick = () => { linhaItem(); totalPedido(); };
  $('#formPedido').onsubmit = async (e) => {
    e.preventDefault();
    $('#pSalvar').disabled = true;
    try {
      await post('/api/pedidos', {
        colportorId, cliente: $('#pCliente').value.trim(), telefone: $('#pTelefone').value.trim(), endereco: $('#pEndereco').value.trim(),
        entrega: $('#pEntrega').value, itens: itensPedido(), obs: $('#pObs').value.trim(), chave: $('#formPedido').dataset.chave,
      });
      dlgPedido.close();
      toast(`📦 Pedido salvo para ${diaBr($('#pEntrega').value)}. Você recebe lembrete na véspera e no dia.`);
    } catch (err) { $('#pSalvar').disabled = false; toast(err.message); }
  };
  const dlgEntregar = $('#dlgEntregar');
  let pedidoAtual = null;
  function atualizarEntrega() {
    const parc = document.querySelector('input[name=epag]:checked')?.value === PARCELADO;
    $('#eParcBox').hidden = !parc;
    if (pedidoAtual) $('#eEntrada').placeholder = `mínimo ${brl(pedidoAtual.compra)}`;
  }
  $('#ePagamento').onchange = atualizarEntrega;
  document.addEventListener('click', async (e) => {
    const rb = e.target.closest('[data-receber]');
    if (rb) { abrirRecebimento(rb.dataset.receber); return; }
    const en = e.target.closest('[data-entregar]');
    if (en) {
      pedidoAtual = pedidosVisiveis().find((p) => p.id === en.dataset.entregar);
      if (!pedidoAtual) return;
      $('#eResumo').innerHTML = `<b>${esc(pedidoAtual.cliente)}</b> · ${esc(pedidoAtual.descricao)}<br>Compra ${brl(pedidoAtual.compra)} · ao público ${brl(pedidoAtual.publico)}`;
      $('#ePagamento').innerHTML = opcoesPag('epag');
      $('#eEntrada').value = ''; $('#eParcelas').value = 1;
      $('#eSalvar').disabled = false;
      atualizarEntrega();
      dlgEntregar.showModal();
      return;
    }
    const cp = e.target.closest('[data-cancelar-ped]');
    if (cp) {
      const p = pedidosVisiveis().find((x) => x.id === cp.dataset.cancelarPed);
      if (!p || !confirm(`Cancelar o pedido de ${p.cliente}?`)) return;
      try { await post(`/api/pedidos/${p.id}/cancelar`); toast('Pedido cancelado.'); } catch (err) { toast(err.message); }
      return;
    }
    const fx = e.target.closest('[data-fechar]');
    if (fx) fx.closest('dialog')?.close();
  });
  $('#formEntregar').onsubmit = async (e) => {
    e.preventDefault();
    if (!pedidoAtual) return;
    const pagamento = document.querySelector('input[name=epag]:checked')?.value;
    const parc = pagamento === PARCELADO;
    if (parc && paraNumero($('#eEntrada').value) + 0.005 < pedidoAtual.compra) { toast(`A entrada precisa cobrir o preço de compra (${brl(pedidoAtual.compra)}).`); return; }
    $('#eSalvar').disabled = true;
    try {
      const r = await post(`/api/pedidos/${pedidoAtual.id}/entregar`, { pagamento, ...(parc ? { entrada: paraNumero($('#eEntrada').value), parcelas: Number($('#eParcelas').value) || 1 } : {}) });
      dlgEntregar.close();
      toast(`✅ Pedido de ${r.pedido.cliente} entregue: virou ${r.vendas} venda(s) e já conta para a meta.`);
    } catch (err) { $('#eSalvar').disabled = false; toast(err.message); }
  };

  // ---------- Simulador de WhatsApp ----------
  async function enviarChat(texto, messageId = `sim-${uuid()}`) {
    if (!texto.trim()) return;
    try {
      const r = await post('/api/simular', { colportorId, texto, messageId });
      if (r.duplicada) {
        toast('🛡️ Mensagem repetida detectada — ignorada, nenhuma venda duplicada.');
        return;
      }
      ultimoEnvio = { texto, messageId };
      $('#btnReenviar').disabled = false;
      const ult = [...(r.respostas || [])].reverse().find((x) => x.botoes);
      botoesChat = ult ? ult.botoes.map((b) => b.toLowerCase()) : ['minhas vendas', 'produtos', 'ajuda'];
      renderColportor();
    } catch (e) { toast(e.message); }
  }
  $('#chatForm').onsubmit = (e) => {
    e.preventDefault();
    const t = $('#chatInput').value;
    $('#chatInput').value = '';
    enviarChat(t);
  };
  $('#btnReenviar').onclick = () => ultimoEnvio && enviarChat(ultimoEnvio.texto, ultimoEnvio.messageId);

  // ---------- Gestão: mensagem do Diretor para a equipe (com o nome de cada um) ----------
  const SUGESTOES_MSG = [
    'Bom dia, {nome}! Hoje é dia de vitória. Deus vai na frente abrindo as portas. Vamos com tudo! 💪',
    '{nome}, cada porta em que você bate leva esperança para uma família. Conte comigo hoje! 🙏',
    'Bom dia, {nome}! Sejam firmes e inabaláveis (1 Co 15:58): o seu trabalho não é em vão. 🏔️',
  ];
  const personalizarMsg = (t, c) => {
    const nome = String(c?.nome || '').trim().split(/\s+/)[0] || '';
    const re = /\{\s*(primeiro\s+)?nome\s*\}/gi;
    return re.test(t) ? t.replace(re, nome) : `Olá, ${nome}! ${t}`;
  };
  const destinoMsg = () => {
    const d = $('#msgDestino').value;
    return d === 'todos' ? S.colportores : S.colportores.filter((c) => c.liderId === d);
  };
  function atualizarMensagem() {
    const t = $('#msgTexto').value.trim();
    const lista = destinoMsg();
    $('#msgConta').textContent = `${$('#msgTexto').value.length}/900`;
    $('#btnMsgEnviar').textContent = `Enviar para ${lista.length} colportor${lista.length === 1 ? '' : 'es'}`;
    $('#btnMsgEnviar').disabled = t.length < 3 || !lista.length;
    const ex = lista.slice(0, 2);
    $('#msgPrevia').hidden = !t || !ex.length;
    $('#msgPrevia').innerHTML = ex.map((c) => `<div class="bolha-previa"><span class="dica">${esc(c.nome)} recebe:</span>${esc(personalizarMsg(t, c))}</div>`).join('');
  }
  async function carregarHistoricoMsg() {
    try {
      const res = await chamar('/api/mensagens');
      if (res.status === 404) { mensagemIndisponivel = true; $('#cardMensagem').hidden = true; return; } // servidor ainda sem o recurso
      if (!res.ok) return;
      const { historico } = await res.json();
      const lider = (id) => S?.gestores?.find((g) => g.id === id)?.nome;
      $('#msgHistorico').innerHTML = historico.slice(0, 5).map((m) => `<li><span class="dica">${new Date(m.em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · ${m.destino === 'todos' ? 'todos' : `grupo de ${esc(lider(m.destino) || '?')}`} · ${m.qtd} enviadas</span>${esc(m.texto)}</li>`).join('');
    } catch { /* sem histórico */ }
  }
  let historicoMsgCarregado = false;
  let mensagemIndisponivel = false;
  function renderMensagem() {
    const card = $('#cardMensagem');
    card.hidden = !eu?.diretor || mensagemIndisponivel;
    if (card.hidden) return;
    const sel = $('#msgDestino');
    const atual = sel.value;
    const opcoes = '<option value="todos">Todos os colportores</option>'; // os líderes saem com todos: não há grupos
    if (sel.innerHTML !== opcoes) { sel.innerHTML = opcoes; sel.value = [...sel.options].some((o) => o.value === atual) ? atual : 'todos'; }
    if (!$('#msgSugestoes').children.length) {
      $('#msgSugestoes').innerHTML = SUGESTOES_MSG.map((s, i) => `<button type="button" class="chip" data-i="${i}">${esc(s.slice(0, 38))}…</button>`).join('');
      $('#msgSugestoes').onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) { $('#msgTexto').value = SUGESTOES_MSG[b.dataset.i]; atualizarMensagem(); } };
    }
    atualizarMensagem();
    if (!historicoMsgCarregado) { historicoMsgCarregado = true; carregarHistoricoMsg(); }
  }
  $('#msgTexto').oninput = atualizarMensagem;
  $('#msgDestino').onchange = atualizarMensagem;
  $('#btnMsgNome').onclick = () => {
    const ta = $('#msgTexto');
    const i = ta.selectionStart ?? ta.value.length;
    ta.value = ta.value.slice(0, i) + '{nome}' + ta.value.slice(ta.selectionEnd ?? i);
    ta.focus(); ta.selectionStart = ta.selectionEnd = i + 6;
    atualizarMensagem();
  };
  $('#btnMsgEnviar').onclick = async () => {
    const texto = $('#msgTexto').value.trim();
    const destino = $('#msgDestino').value;
    const n = destinoMsg().length;
    if (!confirm(`Enviar esta mensagem para ${n} colportor(es), cada um com o próprio nome?`)) return;
    const btn = $('#btnMsgEnviar');
    btn.disabled = true;
    try {
      const r = await post('/api/mensagem', { texto, destino });
      if (r.erro) throw new Error(r.erro);
      toast(`📣 Mensagem enviada para ${r.enviados} colportor(es).`);
      $('#msgTexto').value = '';
      carregarHistoricoMsg();
    } catch (e) { toast(e.message); } finally { atualizarMensagem(); }
  };

  // ---------- Gestão ----------
  $('#btnLembrete').onclick = async () => {
    try {
      const r = await post('/api/lembretes');
      toast(r.enviados.length ? `⏰ Lembrete enviado para ${r.enviados.length} colportor(es).` : 'Nenhum colportor para lembrar.');
    } catch (e) { toast(e.message); }
  };

  // ---------- Cadastro (pelo aplicativo, com e-mail + senha e aprovação do Diretor) ----------
  const PERFIS = { colportor: 'Colportor', lider: 'Líder', caixa: 'Caixa', diretor: 'Diretor' };
  const CIDADES = ['Iguatu', 'Acopiara', 'Cariús', 'Cedro', 'Crato', 'Deputado Irapuan Pinheiro', 'Icó', 'Jaguaretama', 'Jaguaribe',
    'Juazeiro do Norte', 'Jucás', 'Lavras da Mangabeira', 'Limoeiro do Norte', 'Milhã', 'Mombaça', 'Morada Nova', 'Orós', 'Pereiro',
    'Piquet Carneiro', 'Quixadá', 'Quixelô', 'Quixeré', 'Russas', 'Saboeiro', 'Senador Pompeu', 'Solonópole', 'Tauá', 'Várzea Alegre'];
  $('#listaCidades').innerHTML = CIDADES.map((c) => `<option value="${c}">`).join('');
  let cad = { perfil: null, id: null };
  // Cadastro em telas: colportor passa por dados → curso → segmento → local → meta; gestores, dados → cidade.
  const TELAS = { colportor: ['dados', 'curso', 'segmento', 'local', 'meta'], lider: ['dados', 'local'], diretor: ['dados', 'local'] };
  const TELA_DO_ERRO = { nome: 'dados', apelido: 'dados', email: 'dados', senha: 'dados', confirmarSenha: 'dados', telefone: 'dados', curso: 'curso', faculdade: 'curso', segmento: 'segmento', cidade: 'local', meta: 'meta' };
  let telaAtual = 0;
  let opcoes = null;
  const telas = () => TELAS[cad.perfil] || ['dados'];

  async function carregarOpcoes() {
    if (opcoes) return opcoes;
    try { const r = await chamar('/api/opcoes-cadastro'); if (r.ok) opcoes = await r.json(); } catch { /* segue sem a lista */ }
    if (opcoes == null) opcoes = { cursos: [], locais: [], campanha: {}, hoje: '' };
    $('#listaCursos').innerHTML = [...new Set(opcoes.cursos.map((c) => c.nome))].map((n) => `<option value="${esc(n)}">`).join('');
    $('#listaFaculdades').innerHTML = [...new Set(opcoes.cursos.map((c) => c.faculdade).filter(Boolean))].map((n) => `<option value="${esc(n)}">`).join('');
    return opcoes;
  }
  function bolsaDoCurso() {
    const f = $('#formCad');
    const cur = semAcento(f.curso.value); const fac = semAcento(f.faculdade.value);
    const doCurso = (opcoes?.cursos || []).filter((c) => semAcento(c.nome) === cur);
    return doCurso.find((c) => semAcento(c.faculdade) === fac) || doCurso.find((c) => !c.faculdade) || null;
  }
  const diasUteis = (de, ate) => { let n = 0; for (let d = new Date(`${de}T12:00:00Z`), f = new Date(`${ate}T12:00:00Z`); d <= f; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() !== 6) n += 1; return n; };
  function atualizarMetaCad() {
    const f = $('#formCad');
    const b = bolsaDoCurso();
    $('#cadOpBolsa').hidden = !b;
    $('#cadOpBolsaTxt').textContent = b ? `${b.nome}${b.faculdade ? ` (${b.faculdade})` : ''}: ${brl0(b.metaBolsa)}` : '';
    $('#cadSemBolsa').hidden = Boolean(b);
    $('#cadSemBolsa').textContent = `O curso "${f.curso.value}"${f.faculdade.value ? ` (${f.faculdade.value})` : ''} ainda não tem meta de bolsa cadastrada. Escolha a sua própria meta.`;
    if (!b && f.metaTipo.value === 'bolsa') f.metaTipo.value = 'propria';
    if (!f.metaTipo.value) f.metaTipo.value = b ? 'bolsa' : 'propria';
    $('#cadCampoValor').hidden = f.metaTipo.value !== 'propria';
    const valor = f.metaTipo.value === 'bolsa' ? b?.metaBolsa : Number(String(f.metaValor.value).replace(/\./g, '').replace(',', '.'));
    const hoje = opcoes?.hoje || S?.hoje || '';
    const dias = f.ate.value && hoje && f.ate.value >= hoje ? diasUteis(hoje, f.ate.value) : 0;
    $('#cadPorDia').textContent = valor > 0 && dias ? `São ${dias} dias de trabalho (sem sábados): precisa vender cerca de ${brl0(valor / dias)} por dia.` : '';
  }
  $$('#formCad input[name=metaTipo]').forEach((r) => (r.onchange = atualizarMetaCad));
  $('#formCad').metaValor.oninput = atualizarMetaCad;
  $('#formCad').ate.onchange = atualizarMetaCad;

  function prepararTela(nome) {
    const f = $('#formCad');
    if (nome === 'local') {
      const col = cad.perfil === 'colportor';
      const locs = col ? (opcoes?.locais || []) : [];
      $('#localTitulo').textContent = col ? 'Onde você vai colportar' : 'Sua cidade';
      $('#campoLocal').hidden = !locs.length;
      $('#campoCidade').firstChild.textContent = locs.length ? 'Ou digite a cidade ' : 'Cidade ';
      if (locs.length && !f.localId.options.length) {
        const grupos = { cidade: 'Cidades', bairro: 'Bairros de Fortaleza' };
        f.localId.innerHTML = '<option value="">Escolha…</option>' + Object.entries(grupos).map(([t, rot]) => {
          const itens = locs.filter((l) => l.tipo === t);
          return itens.length ? `<optgroup label="${rot}">${itens.map((l) => `<option value="${l.id}">${esc(l.nome)}</option>`).join('')}</optgroup>` : '';
        }).join('');
      }
    }
    if (nome === 'meta') {
      if (opcoes?.hoje) f.ate.min = opcoes.hoje;
      if (opcoes?.campanha?.fim) f.ate.max = opcoes.campanha.fim;
      atualizarMetaCad();
    }
  }
  function mostrarTela(i) {
    const lista = telas();
    telaAtual = Math.max(0, Math.min(i, lista.length - 1));
    const nome = lista[telaAtual];
    prepararTela(nome);
    $$('#formCad .cad-tela').forEach((el) => { el.hidden = el.dataset.tela !== nome; });
    const total = lista.length + 1; // + a escolha do perfil
    $('#cadPassoTxt').textContent = `Passo ${telaAtual + 2} de ${total}`;
    $('#cadBarra').style.width = `${((telaAtual + 2) / total) * 100}%`;
    $('#btnCadEnviar').textContent = telaAtual === lista.length - 1 ? 'Enviar cadastro' : 'Continuar';
    setTimeout(() => [...$(`#formCad .cad-tela[data-tela="${nome}"]`).querySelectorAll('input:not([type=radio]):not([readonly]), select')].find((x) => !x.closest('[hidden]') && !x.value)?.focus(), 50);
    window.scrollTo({ top: 0 });
  }
  function errosDaTela(nome) {
    const f = $('#formCad'); const e = {};
    if (nome === 'dados') {
      if (!/[a-zà-ú]{2,}\s+[a-zà-ú]{2,}/i.test(f.nome.value)) e.nome = 'Informe nome e sobrenome.';
      if (!/^\S+@\S+\.\S+$/.test(f.email.value.trim())) e.email = 'E-mail inválido.';
      if (f.telefone.value.replace(/\D/g, '').length < 10) e.telefone = 'Informe o WhatsApp com DDD, ex.: (88) 99999-9999.';
    }
    if (nome === 'curso') {
      if (f.curso.value.trim().length < 2) e.curso = 'Informe o seu curso.';
      if (f.faculdade.value.trim().length < 2) e.faculdade = 'Informe a sua faculdade.';
    }
    if (nome === 'segmento' && !f.segmento.value) e.segmento = 'Escolha o seu segmento.';
    if (nome === 'local' && !f.localId.value && f.cidade.value.trim().length < 2) e.cidade = cad.perfil === 'colportor' ? 'Escolha na lista ou digite a cidade.' : 'Informe a cidade.';
    if (nome === 'meta') {
      if (f.metaTipo.value === 'propria' && !(Number(String(f.metaValor.value).replace(/\./g, '').replace(',', '.')) > 0)) e.meta = 'Informe o valor da sua meta.';
      else if (!f.ate.value) e.meta = 'Informe até que data vai colportar.';
    }
    return e;
  }

  function passo(n) {
    $$('.cad-passo').forEach((el) => { el.hidden = Number(el.dataset.passo) !== n; });
  }
  $$('.perfil').forEach((b) => (b.onclick = async () => {
    cad.perfil = b.dataset.perfil;
    $('#cadPerfilChip').textContent = PERFIS[cad.perfil];
    await carregarOpcoes();
    mostrarErros();
    passo(2);
    mostrarTela(0);
  }));
  $('#btnCadVoltar').onclick = () => { mostrarErros(); if (telaAtual > 0) mostrarTela(telaAtual - 1); else passo(1); };

  function mostrarErros(erros = {}) {
    $$('#formCad [data-erro]').forEach((el) => { el.textContent = erros[el.dataset.erro] || ''; });
    $$('#formCad input').forEach((i) => i.classList.toggle('invalido', Boolean(erros[i.name])));
    const primeiro = Object.keys(erros).map((k) => TELA_DO_ERRO[k]).find((t) => t && telas().includes(t));
    if (primeiro && telas()[telaAtual] !== primeiro) mostrarTela(telas().indexOf(primeiro));
  }
  // Na nuvem a senha já foi criada no "Criar conta" (fica só no Supabase Auth): o cadastro não pede nem envia senha.
  if (SB) { $('#campoSenhaCad').hidden = true; $$('#campoSenhaCad input').forEach((i) => { i.disabled = true; }); }

  $('#formCad').onsubmit = async (e) => {
    e.preventDefault();
    const lista = telas();
    const erroTela = errosDaTela(lista[telaAtual]);
    if (Object.keys(erroTela).length) { mostrarErros(erroTela); return; }
    mostrarErros();
    if (telaAtual < lista.length - 1) { mostrarTela(telaAtual + 1); return; }
    const f = new FormData(e.target);
    const corpo = { perfil: cad.perfil, ...Object.fromEntries(f) };
    if (cad.perfil !== 'colportor') for (const k of ['curso', 'faculdade', 'segmento', 'localId', 'metaTipo', 'metaValor', 'ate']) delete corpo[k];
    const btn = $('#btnCadEnviar');
    btn.disabled = true;
    btn.textContent = 'Enviando…';
    try {
      const res = await chamar('/api/cadastro', { method: 'POST', body: corpo });
      const r = await res.json();
      if (!res.ok) { mostrarErros(r.erros || { geral: r.erro }); return; }
      if (SB) { // e-mail já confirmado pelo login: vai direto para a aprovação (ou entra, se for o 1º Diretor)
        mostrarErros();
        $('#formCad').reset();
        if (r.status === 'aprovado') { toast('✅ Cadastro concluído!'); await depoisDoLogin(); }
        else mostrarAguardando(`Seu cadastro como ${PERFIS[r.perfil] || ''} foi enviado e está aguardando a aprovação do Diretor. Esta tela se atualiza sozinha quando ele aprovar.`);
        return;
      }
      mostrarErros();
      e.target.reset();
      const nome = PERFIS[r.perfil] || '';
      if (r.primeiroDiretor) {
        $('#cadFimTitulo').textContent = 'Cadastro concluído — você é o Diretor da equipe';
        $('#cadFimTexto').textContent = 'Como é o primeiro Diretor, o cadastro entrou direto e você já está conectado. A partir de agora, é você quem aprova os novos cadastros.';
        await carregarEu();
      } else {
        $('#cadFimTitulo').textContent = 'Cadastro enviado!';
        $('#cadFimTexto').textContent = `Seu cadastro como ${nome} foi enviado ao Diretor. Assim que ele aprovar, você entra com o seu e-mail e a sua senha.`;
      }
      passo(3);
    } catch { mostrarErros({ geral: 'Sem conexão com o servidor. Tente de novo.' }); }
    finally { btn.disabled = false; btn.textContent = telaAtual === telas().length - 1 ? 'Enviar cadastro' : 'Continuar'; }
  };
  $('#btnNovoCad').onclick = () => { cad = { perfil: null, id: null }; passo(1); };

  // ---------- Diretor: entrar e aprovar ----------
  let eu = null;
  let cadastros = [];
  let carregando = null;

  /** Quem está usando. Devolve 'ok', 'sem-sessao' (login vencido/inválido) ou 'falha' (rede/servidor). */
  async function carregarEu() {
    let estado = 'ok';
    try {
      const res = await chamar('/api/eu');
      if (res.ok) eu = await res.json();
      else { estado = res.status === 401 ? 'sem-sessao' : 'falha'; if (estado === 'sem-sessao') eu = null; }
    } catch { estado = 'falha'; }
    renderDiretor();
    if (eu?.diretor) carregarCadastros();
    return estado;
  }

  function carregarCadastros() {
    clearTimeout(carregando);
    carregando = setTimeout(async () => {
      const res = await chamar('/api/cadastros');
      if (res.status === 403) { eu = { ...eu, diretor: null }; renderDiretor(); return; }
      cadastros = (await res.json()).cadastros || [];
      renderDiretor();
    }, 100);
  }

  function renderDiretor() {
    const el = $('#diretorConteudo');
    $('#cardDiretor').hidden = Boolean(SB) && !eu?.gestor;
    $('#menuConta').hidden = !SB && !eu?.gestor;
    // quem está conectado (nome e perfil) no menu
    const pessoa = eu?.gestor || eu?.colportor;
    const perfil = eu?.gestor ? PERFIS[eu.gestor.perfil] : eu?.colportor ? 'Colportor'
      : eu?.cadastro ? `${PERFIS[eu.cadastro.perfil] || ''} · aguardando aprovação` : '';
    $('#menuQuem').hidden = !pessoa && !eu?.cadastro;
    $('#menuQuem').innerHTML = pessoa || eu?.cadastro
      ? `<b>👤 ${esc((pessoa || eu.cadastro).nome)}</b>${esc(perfil)}${eu?.email ? ` · ${esc(eu.email)}` : ''}` : '';
    if (!eu?.gestor) {
      if (S) renderCursos();
      $('#diretorInfo').textContent = '';
      el.innerHTML = `
        <p class="dica">Diretor e Líder entram com o próprio e-mail e a senha. O Diretor aprova os cadastros; o Líder monta a escala de assistência.</p>
        <form id="formLogin" class="form-entrar" action="#" method="post" novalidate style="margin-top:10px">
          <label class="campo">E-mail <input name="email" type="email" autocomplete="username" maxlength="120" required /></label>
          <label class="campo">Senha<span class="senha-wrap"><input name="senha" type="password" autocomplete="current-password" maxlength="72" required /><button type="button" class="olho" data-olho aria-label="Mostrar senha" title="Mostrar senha">👁</button></span></label>
          <button class="btn primario" type="submit">Entrar</button>
        </form>
        <p id="loginMsg" class="erro" role="alert" style="margin-top:8px"></p>
        <p class="dica">Esqueceu a senha? No aplicativo do Mac, rode <b>npm run senha -- seu@email</b> para criar uma nova.</p>`;
      $('#formLogin').onsubmit = entrar;
      return;
    }
    if (S) renderCursos();
    $('#diretorInfo').innerHTML = `${esc(eu.gestor.nome.split(' ')[0])} (${PERFIS[eu.gestor.perfil]}) · <button class="link" id="btnSair">sair</button>`;
    $('#btnSair').onclick = sairDoApp;
    if (eu.gestor.perfil !== 'diretor') {
      el.innerHTML = `<p class="dica">Você entrou como <b>Líder</b>. Monte a sua escala de assistência da semana no Mapa.</p>
        <button class="btn primario" data-ir="mapa" style="margin-top:10px">🗓️ Abrir a minha escala</button>`;
      return;
    }
    const pend = cadastros.filter((c) => c.status === 'pendente');
    const recus = cadastros.filter((c) => c.status === 'recusado');
    el.innerHTML = (pend.length ? pend.map((c) => `
      <div class="pendente-item">
        <div class="linha"><b>${esc(c.nome)}</b><span class="chip">${PERFIS[c.perfil]}</span></div>
        <span class="dica">${esc(c.email)} · ${esc(c.telefoneFmt)} · ${esc(c.cidade)}${c.curso ? ` · ${esc(c.curso)}` : ''}${c.faculdade ? ` (${esc(c.faculdade)})` : ''}${c.segmento ? ` · ${esc(c.segmento)}` : ''}${c.meta ? ` · meta: ${c.meta.tipo === 'bolsa' ? 'bolsa do curso' : `R$ ${esc(c.meta.metaValor)}`}${c.meta.ate ? `, até ${dataBr(c.meta.ate)}` : ''}` : ''}</span>
        <span class="dica">${c.apelido ? `Apelido: ${esc(c.apelido)} · ` : ''}Pedido em ${new Date(c.criadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>
        <div class="acoes-pend">
          <button class="btn primario pequeno" data-aprovar="${c.id}">Aprovar</button>
          <button class="btn pequeno perigo" data-recusar="${c.id}">Recusar</button>
        </div>
      </div>`).join('') : '<p class="vazio">Nenhum cadastro aguardando aprovação.</p>')
      + (recus.length ? `<p class="dica" style="margin-top:8px">Recusados: ${recus.map((c) => esc(c.nome)).join(', ')}</p>` : '');
    el.querySelectorAll('[data-aprovar]').forEach((b) => (b.onclick = () => decidir(b.dataset.aprovar, 'aprovar', b)));
    el.querySelectorAll('[data-recusar]').forEach((b) => (b.onclick = () => {
      const c = cadastros.find((x) => x.id === b.dataset.recusar);
      if (confirm(`Recusar o cadastro de ${c?.nome}?`)) decidir(b.dataset.recusar, 'recusar', b);
    }));
  }

  async function decidir(id, acao, btn) {
    btn.disabled = true;
    try {
      await post(`/api/cadastros/${id}/${acao}`, {});
      const c = cadastros.find((x) => x.id === id);
      toast(acao === 'aprovar' ? `✅ ${c?.nome} aprovado(a) e avisado(a).` : `Cadastro de ${c?.nome} recusado.`);
      carregarCadastros();
    } catch (err) { btn.disabled = false; toast(err.message); }
  }

  async function entrar(e) {
    e.preventDefault();
    const f = e.target;
    const msg = $('#loginMsg');
    msg.textContent = '';
    if (!emailOk(f.email.value.trim()) || !f.senha.value) { msg.textContent = 'Informe o e-mail e a senha.'; return; }
    try {
      await post('/api/login', { email: f.email.value.trim(), senha: f.senha.value });
      salvarNoNavegador(f.email.value.trim(), f.senha.value);
      await carregarEu();
      toast(`Você entrou como ${PERFIS[eu?.gestor?.perfil] || 'gestor'}.`);
      if (S) render();
    } catch (err) { msg.textContent = err.message; }
  }

  // ---------- Senha: mostrar/ocultar, validar e trocar (nos dois modos) ----------
  const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
  function conferirNovaSenha(senha, confirmar) {
    if (senha.length < 8) return 'A senha precisa ter pelo menos 8 caracteres.';
    if (senha.length > 72) return 'A senha pode ter no máximo 72 caracteres.';
    if (senha !== confirmar) return 'As senhas não conferem.';
    return null;
  }
  function msgForm(form, texto, ok = false) {
    const m = form.querySelector('[data-msg]');
    m.textContent = texto;
    m.classList.toggle('ok', ok);
  }
  /** Oferece salvar e-mail + senha no gerenciador de senhas do NAVEGADOR (o app não guarda a senha). */
  async function salvarNoNavegador(email, senha, nome) {
    try {
      if (email && senha && window.PasswordCredential && navigator.credentials?.store) {
        await navigator.credentials.store(new PasswordCredential({ id: email, password: senha, name: nome || email }));
      }
    } catch { /* navegador sem suporte (ex.: Safari usa o próprio formulário) */ }
  }
  async function ocupado(form, fn) {
    const b = form.querySelector('[type=submit]');
    const t = b.textContent;
    b.disabled = true; b.textContent = 'Aguarde…';
    try { await fn(); } finally { b.disabled = false; b.textContent = t; }
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-olho]');
    if (!b) return;
    const i = b.parentElement.querySelector('input');
    const ver = i.type === 'password';
    i.type = ver ? 'text' : 'password';
    b.setAttribute('aria-pressed', String(ver));
    b.setAttribute('aria-label', ver ? 'Ocultar senha' : 'Mostrar senha');
    b.title = b.getAttribute('aria-label');
    b.textContent = ver ? '🙈' : '👁';
  });
  $('#btnSenhaMenu').onclick = () => {
    const f = $('#formSenha');
    f.reset();
    msgForm(f, '');
    // no modo local pede a senha atual (se já tiver); na nuvem quem confere a conta é o login do Supabase
    const pedeAtual = !SB && Boolean(eu?.gestor?.temSenha);
    $('#campoSenhaAtual').hidden = !pedeAtual;
    f.atual.disabled = !pedeAtual;
    f.email.value = eu?.email || eu?.gestor?.email || '';
    fecharMenu();
    $('#dlgSenha').showModal();
    setTimeout(() => (pedeAtual ? f.atual : f.senha).focus(), 50);
  };
  $('#btnSenhaCancelar').onclick = () => $('#dlgSenha').close();
  $('#formSenha').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    ocupado(f, async () => {
      const erro = conferirNovaSenha(f.senha.value, f.confirmar.value);
      if (erro) { msgForm(f, erro); return; }
      try {
        if (SB) { const { error } = await sb.auth.updateUser({ password: f.senha.value }); if (error) throw error; }
        else { await post('/api/senha', { atual: f.atual.value, senha: f.senha.value, confirmar: f.confirmar.value }); await carregarEu(); }
        await salvarNoNavegador(f.email.value, f.senha.value);
        $('#dlgSenha').close();
        f.reset();
        toast('🔑 Senha salva. Na próxima vez, entre com o e-mail e esta senha.');
      } catch (err) { msgForm(f, SB ? erroAuth(err) : err.message); }
    });
  };

  function renderCursos() {
    $('#listaCursos').innerHTML = [...new Set(S.cursos.map((c) => c.nome))].map((n) => `<option value="${esc(n)}">`).join('');
    $('#listaFaculdades').innerHTML = [...new Set(S.cursos.map((c) => c.faculdade).filter(Boolean))].map((n) => `<option value="${esc(n)}">`).join('');
    const ehDiretor = Boolean(eu?.diretor);
    $('#formCurso').hidden = !ehDiretor;
    $('#importarCursos').hidden = !ehDiretor;
    $('#qtdCursos').textContent = S.cursos.length ? `${S.cursos.length} curso(s)` : '';
    $('#cursosDica').textContent = ehDiretor
      ? 'Para alterar um valor, clique em editar ou salve o curso de novo com o mesmo nome.'
      : 'Somente o Diretor cadastra e altera as metas de bolsa.';
    const termo = semAcento($('#buscaCurso').value);
    const visiveis = termo ? S.cursos.filter((c) => semAcento(`${c.nome} ${c.faculdade}`).includes(termo)) : S.cursos;
    $('#buscaCurso').hidden = S.cursos.length < 8;
    $('#listaCursosMeta').innerHTML = !S.cursos.length ? '<li class="vazio">Nenhuma meta de bolsa cadastrada ainda.</li>'
      : !visiveis.length ? '<li class="vazio">Nenhum curso encontrado.</li>' : visiveis.map((c) => `
      <li><div><b>${esc(c.nome)}</b><small>${c.faculdade ? esc(c.faculdade) : 'todas as faculdades'}</small></div><div style="display:flex;gap:10px;align-items:center"><b>${brl0(c.metaBolsa)}</b>
      ${ehDiretor ? `<button class="link" data-editar-curso="${c.id}">editar</button><button class="link" style="color:var(--bad)" data-remover-curso="${c.id}">remover</button>` : ''}</div></li>`).join('')
;
    $$('[data-editar-curso]').forEach((b) => (b.onclick = () => {
      const c = S.cursos.find((x) => x.id === b.dataset.editarCurso);
      const f = $('#formCurso');
      f.nome.value = c.nome; f.faculdade.value = c.faculdade || ''; f.metaBolsa.value = String(c.metaBolsa).replace('.', ','); f.dataset.id = c.id;
      f.metaBolsa.focus();
    }));
    $$('[data-remover-curso]').forEach((b) => (b.onclick = async () => {
      const c = S.cursos.find((x) => x.id === b.dataset.removerCurso);
      if (!confirm(`Remover a meta de bolsa de ${c.nome}?`)) return;
      try { await post(`/api/cursos/${c.id}/remover`); toast('Curso removido.'); } catch (err) { toast(err.message); }
    }));
  }
  $('#buscaCurso').oninput = () => renderCursos();
  $('#formCurso').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await post('/api/cursos', { id: f.dataset.id || undefined, nome: f.nome.value, faculdade: f.faculdade.value, metaBolsa: f.metaBolsa.value });
      f.reset(); f.dataset.id = '';
      toast('🎓 Meta de bolsa salva.');
    } catch (err) { toast(err.message); }
  };

  // ---------- Importar metas de bolsa (planilha) ----------
  const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  function carregarXlsx() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    return new Promise((ok, erro) => {
      const s = document.createElement('script');
      s.src = XLSX_URL;
      s.onload = () => ok(window.XLSX);
      s.onerror = () => erro(new Error('Não foi possível carregar o leitor de planilhas (sem internet?). Tente um arquivo .csv.'));
      document.head.appendChild(s);
    });
  }
  const semAcento = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

  /** Lê a planilha e devolve [{ linha, curso, faculdade, meta }], achando as colunas pelo cabeçalho. */
  async function lerPlanilhaCursos(arquivo) {
    const XLSX = await carregarXlsx();
    const wb = XLSX.read(await arquivo.arrayBuffer(), { type: 'array' });
    const linhas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
    // procura a linha de cabeçalho nas 15 primeiras linhas
    let cab = -1; let col = {};
    for (let i = 0; i < Math.min(15, linhas.length) && cab < 0; i++) {
      const h = linhas[i].map(semAcento);
      const curso = h.findIndex((x) => /^curso/.test(x) || x === 'graduacao');
      const meta = h.findIndex((x) => /meta|bolsa|valor|alvo/.test(x));
      if (curso >= 0 && meta >= 0 && curso !== meta) {
        cab = i;
        col = { curso, meta, faculdade: h.findIndex((x) => /faculdade|instituicao|universidade|ies|campus/.test(x)) };
      }
    }
    if (cab < 0) throw new Error('Não encontrei as colunas "Curso" e "Meta" no cabeçalho da planilha.');
    return linhas.slice(cab + 1).map((l, i) => ({
      linha: cab + i + 2,
      curso: String(l[col.curso] ?? '').trim(),
      faculdade: col.faculdade >= 0 ? String(l[col.faculdade] ?? '').trim() : '',
      meta: typeof l[col.meta] === 'number' ? l[col.meta] : String(l[col.meta] ?? '').replace(/[^\d,.-]/g, ''),
    })).filter((l) => l.curso || l.meta);
  }

  $('#arqCursos').onchange = async (e) => {
    const arq = e.target.files[0];
    e.target.value = '';
    if (!arq) return;
    try {
      const linhas = await lerPlanilhaCursos(arq);
      if (!linhas.length) throw new Error('A planilha não tem linhas de dados.');
      if (!confirm(`Importar ${linhas.length} linha(s) de "${arq.name}"?`)) return;
      const r = await post('/api/cursos/importar', { linhas });
      const msg = `🎓 Importação: ${r.novos} novo(s), ${r.atualizados} atualizado(s)${r.erros.length ? `, ${r.erros.length} com erro` : ''}.`;
      toast(msg, { ms: 9000 });
      if (r.erros.length) $('#cursosDica').textContent = `Linhas não importadas: ${r.erros.slice(0, 8).map((x) => `linha ${x.linha} (${x.erro})`).join('; ')}${r.erros.length > 8 ? '…' : ''}`;
    } catch (err) { toast(err.message, { ms: 9000 }); }
  };

  document.addEventListener('change', async (e) => {
    const sp = e.target.closest('[data-perfil-de]');
    if (sp) {
      const { perfilDe: id, nome, atual } = sp.dataset;
      const novo = sp.value;
      const aviso = novo === 'colportor'
        ? `Mudar ${nome} para Colportor?\n\nNo próximo acesso, o app pede só o curso, o segmento, o local e a meta. Ao enviar, ${nome} entra direto como colportor, sem nova aprovação.`
        : atual === 'colportor'
          ? `Mudar ${nome} para ${PERFIS[novo]}?\n\n${nome} sai do ranking e as vendas registradas como colportor são apagadas.`
          : `Mudar ${nome} para ${PERFIS[novo]}?`;
      if (!confirm(aviso)) { sp.value = atual; return; }
      try {
        const r = await post(`/api/pessoas/${id}/perfil`, { perfil: novo });
        toast(r.completarCadastro ? `✅ ${nome} agora é Colportor. No próximo acesso, completa o cadastro.` : `✅ ${nome} agora é ${PERFIS[r.perfil]}.`, { ms: 7000 });
      } catch (err) { sp.value = atual; toast(err.message); }
      return;
    }
    const loc = e.target.closest('[data-local-colp]');
    if (loc) { try { await post(`/api/colportores/${loc.dataset.localColp}/local`, { localId: loc.value }); toast('📍 Local atualizado.'); } catch (err) { toast(err.message); } return; }
    const s = e.target.closest('[data-grupo]');
    if (!s) return;
    try { await post(`/api/colportores/${s.dataset.grupo}/lider`, { liderId: s.value || null }); toast('👥 Grupo atualizado.'); }
    catch (err) { toast(err.message); }
  });

  function renderEquipe() {
    renderCursos();
    const pessoas = [
      ...S.gestores.filter((g) => g.perfil === 'diretor'),
      ...S.gestores.filter((g) => g.perfil === 'lider'),
      ...S.colportores.map((c) => ({ ...c, perfil: 'colportor' })),
    ];
    $('#qtdEquipe').textContent = `${S.colportores.length} colportores · ${S.gestores.length} na gestão`;
    const lids = S.gestores.filter((g) => g.perfil === 'lider');
    const ehDir = Boolean(eu?.diretor);
    const nomeLider = (id) => lids.find((l) => l.id === id)?.nome;
    $('#listaEquipe').innerHTML = pessoas.length ? pessoas.map((p) => `
      <li><div><b>${esc(p.nome)}</b><small>${esc(p.regiao || '')}${p.curso ? ` · ${esc(p.curso)}` : ''}${p.faculdade ? ` · ${esc(p.faculdade)}` : ''}${p.segmento ? ` · ${esc(p.segmento)}` : ''}</small>
        ${p.perfil === 'colportor' && ehDir && S.locais.some((l) => l.tipo !== 'sede') ? `<select data-local-colp="${p.id}" style="margin-top:6px;padding:6px 8px;font-size:13px"><option value="">Local…</option>${S.locais.filter((l) => l.tipo !== 'sede').map((l) => `<option value="${l.id}" ${p.localId === l.id ? 'selected' : ''}>📍 ${esc(l.rotulo)}</option>`).join('')}</select>` : ''}
</div>
        ${ehDir && p.id !== eu?.diretor?.id
          ? `<select class="sel-perfil" data-perfil-de="${p.id}" data-nome="${esc(p.nome)}" data-atual="${p.perfil}" title="Corrigir o perfil">${Object.entries(PERFIS).map(([k, v]) => `<option value="${k}" ${p.perfil === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`
          : `<span class="chip${p.perfil === 'diretor' ? ' ok' : p.perfil === 'lider' ? ' warn' : ''}"${p.perfil === 'lider' ? ` style="background:${corLider(p.id)};color:#fff"` : ''}>${PERFIS[p.perfil]}</span>`}</li>`).join('')
      : '<li class="vazio">Ninguém cadastrado ainda. O primeiro Diretor a se cadastrar entra direto.</li>';
  }

  // ============================================================
  // Líderes: cores por líder, bonecos no mapa, escala de assistência e painel
  // ============================================================
  const lideresOrd = () => S.gestores.filter((g) => g.perfil === 'lider')
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  // a cor segue o líder (ordem fixa de cadastro), nunca a posição no ranking
  function corLider(id) {
    const i = lideresOrd().findIndex((l) => l.id === id);
    return i >= 0 && i < 3 ? `var(--l${i + 1})` : 'var(--l0)';
  }
  const corReal = (v) => (v.startsWith('var(') ? getComputedStyle(document.documentElement).getPropertyValue(v.slice(4, -1)).trim() : v);
  const primeiro = (n) => nomeSobrenome(n); // nome e sobrenome (há nomes repetidos)
  function km(a, b) {
    if (!a || !b || a.lat == null || b.lat == null) return 0;
    const rad = (x) => (x * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat); const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)) * 10) / 10;
  }
  const fmtKm = (v) => `≈ ${Math.round(v).toLocaleString('pt-BR')} km`;
  const ORDEM_TURNO = { 'Manhã': 0, 'Dia todo': 1, 'Tarde': 2 };
  const DIAS_CURTOS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex'];
  const addDias = (k, n) => new Date(Date.parse(k + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const fmtDia = (k) => new Date(k + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

  const sedeCampanha = () => S.locais.find((l) => l.tipo === 'sede') || null;
  /** Roteiro do líder no dia: sede da campanha → visitas (manhã, dia todo, tarde) → volta à sede. */
  function roteiro(liderId, dia) {
    const lider = sedeCampanha();
    const visitas = S.escala.filter((v) => v.liderId === liderId && v.dia === dia)
      .sort((a, b) => ORDEM_TURNO[a.turno] - ORDEM_TURNO[b.turno] || a.id.localeCompare(b.id));
    let ant = lider; let total = 0;
    const pernas = visitas.map((v) => {
      const c = S.colportores.find((x) => x.id === v.colportorId);
      const d = ant ? km(ant, c) : 0; total += d; ant = c || ant;
      return { ...v, colportor: c, km: d };
    });
    const volta = pernas.length && lider ? km(ant, lider) : 0;
    total += volta;
    return { sede: lider, liderId, pernas, volta, total };
  }

  // ---------- ícones: boneco com mochila (colportor) e líder ----------
  function svgBoneco(cor) {
    return `<svg class="fig" viewBox="0 0 32 42" width="32" height="42" aria-hidden="true">
      <ellipse cx="16" cy="40" rx="8" ry="2" fill="rgba(0,0,0,.28)"/>
      <rect x="3.5" y="15" width="9" height="13" rx="3" fill="#8a5426"/>
      <rect x="5" y="20" width="6" height="4" rx="1.2" fill="#b0733a"/>
      <rect x="11" y="27" width="4" height="10" rx="2" fill="#2f3557"/>
      <rect x="17" y="27" width="4" height="10" rx="2" fill="#2f3557"/>
      <path d="M9.5 18c0-3 3-4.5 6.5-4.5s6.5 1.5 6.5 4.5v10h-13z" fill="${cor}"/>
      <path d="M11.5 15.5 14 27" stroke="#5c3613" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="16" cy="8.5" r="5.6" fill="#f3c9a1" stroke="${cor}" stroke-width="1.6"/>
    </svg>`;
  }
  function svgLider(cor) {
    return `<svg class="fig" viewBox="0 0 40 50" width="40" height="50" aria-hidden="true">
      <ellipse cx="20" cy="48" rx="10" ry="2.4" fill="rgba(0,0,0,.28)"/>
      <circle cx="20" cy="22" r="17" fill="${cor}" stroke="#fff" stroke-width="3"/>
      <circle cx="20" cy="16.5" r="5" fill="#fff"/>
      <path d="M11 31c0-5 4-8 9-8s9 3 9 8z" fill="#fff"/>
      <path d="M31 4l2.2 4.5 4.8.7-3.5 3.4.8 4.8-4.3-2.3-4.3 2.3.8-4.8-3.5-3.4 4.8-.7z" fill="#fbbf24" stroke="#fff" stroke-width="1.2"/>
    </svg>`;
  }
  function iconeBoneco(c, destaque) {
    const cor = 'var(--l0)'; // sem grupos: os líderes saem com todos
    // vários colportores no mesmo local ficam lado a lado
    const mesmos = S.colportores.filter((x) => x.localId && x.localId === c.localId);
    const i = Math.max(0, mesmos.findIndex((x) => x.id === c.id));
    const dx = mesmos.length > 1 ? Math.round((i - (mesmos.length - 1) / 2) * 22) : 0;
    return L.divIcon({
      className: `boneco${destaque ? ' destaque' : ''}`,
      html: `<div style="position:relative">${svgBoneco(cor)}<span class="nome-pin" style="background:${cor}">${esc(primeiro(c.nome))}</span></div>`,
      iconSize: [32, 42], iconAnchor: [16 - dx, 40], popupAnchor: [dx, -36],
    });
  }
  const chaveIcone = {};
  let camadaRota = null;
  function atualizarMarcadores() {
    const rota = (escLiderSel && escLiderSel !== 'todos' && escDiaSel) ? roteiro(escLiderSel, escDiaSel) : null;
    const naRota = new Set(rota ? rota.pernas.map((p) => p.colportorId) : []);
    const lider = (id) => S.gestores.find((g) => g.id === id);
    for (const c of S.colportores) {
      const k = `${c.nome}|${naRota.has(c.id)}|${document.documentElement.dataset.tema || ''}`;
      const html = `<b>${esc(c.nome)}</b><br>${esc(c.regiao)}<br>Hoje: ${brl(c.hoje.valorPublico)} ao público (${c.hoje.vendas} vendas)<br>Campanha: ${brl0(c.campanha.valorPublico)}`;
      if (!marcadores[c.id]) marcadores[c.id] = L.marker([c.lat, c.lng], { icon: iconeBoneco(c, naRota.has(c.id)), riseOnHover: true }).addTo(mapa);
      else if (chaveIcone[c.id] !== k) marcadores[c.id].setIcon(iconeBoneco(c, naRota.has(c.id)));
      chaveIcone[c.id] = k;
      marcadores[c.id].bindPopup(html);
    }
    desenharLocais();
    // trajeto do dia selecionado na escala
    if (camadaRota) { mapa.removeLayer(camadaRota); camadaRota = null; }
    if (rota && rota.pernas.length) {
      const paradas = rota.pernas.map((p) => p.colportor).filter(Boolean);
      const pts = (rota.sede ? [rota.sede, ...paradas, rota.sede] : paradas).map((p) => [p.lat, p.lng]);
      const cor = corReal(corLider(rota.liderId));
      camadaRota = L.layerGroup([
        L.polyline(pts, { color: '#ffffff', weight: 7, opacity: 0.8 }),
        L.polyline(pts, { color: cor, weight: 4, opacity: 0.95, dashArray: '8 8' }),
      ]).addTo(mapa);
    }
    const ls = lideresOrd();
    $('#mapaLegenda').innerHTML = (ls.length
      ? ls.map((l) => `<span><i style="background:${corLider(l.id)}"></i>${esc(l.nome)}</span>`).join('')
      : '') + '<span>🎒 colportor · 🏠 sede · 📍 local</span>';
  }

  // ---------- Locais da campanha: sede, cidades e bairros (Diretor cadastra) ----------
  const num = (v) => Number(v || 0).toLocaleString('pt-BR');
  const semAcentoL = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  function infoLocal(l, html = true) {
    const i = l.info;
    if (!i) return '';
    const partes = [
      `👥 ${num(i.hab)} hab.`,
      `🏫 ${num(i.escPart)} esc. part. · ${num(i.escMun)} esc. mun.`,
      `⛪ ${num(i.igrejas)} igreja${i.igrejas === 1 ? '' : 's'} · ${num(i.membros)} membros`,
    ];
    if (i.pib) partes.push(`💰 PIB per capita ${brl(i.pib)}`);
    return html ? partes.join('<br>') : partes.join(' · ');
  }
  const marcadoresLocal = {};
  let marcandoNoMapa = false;
  let posNova = null;
  function desenharLocais() {
    const visiveis = locaisNoMapa();
    const ids = new Set(visiveis.map((l) => l.id));
    for (const [id, m] of Object.entries(marcadoresLocal)) if (!ids.has(id)) { mapa.removeLayer(m); delete marcadoresLocal[id]; }
    for (const l of visiveis) {
      const sede = l.tipo === 'sede';
      const reais = S.colportores.filter((c) => c.localId === l.id).length;
      const faltam = Math.max(0, (l.previstos || 0) - reais);
      // onde o Diretor sinalizou colportor e ainda não há cadastro: boneco cinza "previsto"
      const icone = faltam ? L.divIcon({
        className: 'boneco previsto',
        html: `<div style="position:relative">${svgBoneco('var(--l0)')}<span class="qtd-prev">${faltam}</span><span class="nome-pin" style="background:var(--l0)">${esc(l.nome)}</span></div>`,
        iconSize: [32, 42], iconAnchor: reais ? [-6, 40] : [16, 40], popupAnchor: [0, -36],
      }) : L.divIcon({
        className: `local-pin${sede ? ' sede' : ''}${l.tipo === 'bairro' ? ' bairro' : ''}`,
        html: `<span class="pin">${sede ? '🏠' : '📍'}<span>${esc(sede ? `Sede · ${l.nome}` : l.nome)}</span></span>`,
        iconSize: [0, 0],
      });
      if (!marcadoresLocal[l.id]) marcadoresLocal[l.id] = L.marker([l.lat, l.lng], { icon: icone, zIndexOffset: sede ? 900 : -500, keyboard: false }).addTo(mapa);
      else { marcadoresLocal[l.id].setLatLng([l.lat, l.lng]); marcadoresLocal[l.id].setIcon(icone); }
      marcadoresLocal[l.id].bindPopup(popupLocal(l));
    }
  }

  function popupLocal(l) {
    {
      const sede = l.tipo === 'sede';
      const qtd = S.colportores.filter((c) => c.localId === l.id).length;
      const s0 = sedeCampanha();
      return (`<b>${sede ? '🏠 ' : ''}${esc(l.rotulo)}</b><br><small>${esc(l.tipoNome)}${!sede && s0 ? ` · ${fmtKm(km(s0, l))} da sede` : ''}</small>
        ${l.info ? `<div style="margin-top:6px;font-size:12px;line-height:1.5">${infoLocal(l)}</div>` : ''}
        ${l.info?.destaque ? '<div style="margin-top:4px;color:#b45309;font-weight:700">★ destacada na planilha</div>' : ''}
        ${l.conferir ? `<div style="margin-top:4px;color:#b45309">⚠️ Conferir o ponto: ${esc(l.conferir)}</div>` : ''}
        ${sede ? '' : `<div style="margin-top:6px"><b>${qtd}</b> colportor${qtd === 1 ? '' : 'es'} cadastrado${qtd === 1 ? '' : 's'}${l.previstos ? ` · <b>${l.previstos}</b> previsto${l.previstos === 1 ? '' : 's'}` : ''}</div>`}`);
    }
  }

  const temColportor = (l) => (l.previstos || 0) > 0 || S.colportores.some((c) => c.localId === l.id);
  /** No mapa: a sede e os locais com colportor. Enquanto nenhum foi sinalizado, mostra todos (para o Diretor sinalizar). */
  function locaisNoMapa() {
    const com = S.locais.filter((l) => l.tipo === 'sede' || temColportor(l));
    return com.some((l) => l.tipo !== 'sede') ? com : S.locais;
  }

  // menu suspenso: geografia da campanha → leva o mapa até o local escolhido
  let marcadorTemp = null;
  function preencherIrPara() {
    const sel = $('#irPara');
    const grupos = [['sede', '🏠 Sede'], ['cidade', `🏙️ Cidades (${S.locais.filter((l) => l.tipo === 'cidade').length})`], ['bairro', `🏘️ Bairros de Fortaleza (${S.locais.filter((l) => l.tipo === 'bairro').length})`]];
    const html = `<option value="">📍 Geografia da campanha — ver no mapa…</option>` + grupos.map(([t, rot]) => {
      const itens = S.locais.filter((l) => l.tipo === t).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
      return itens.length ? `<optgroup label="${rot}">${itens.map((l) => `<option value="${l.id}">${temColportor(l) ? '🎒 ' : ''}${esc(l.nome)}</option>`).join('')}</optgroup>` : '';
    }).join('');
    if (sel.dataset.k !== html) { sel.innerHTML = html; sel.dataset.k = html; }
  }
  $('#irPara').onchange = (e) => {
    const l = S.locais.find((x) => x.id === e.target.value);
    e.target.value = '';
    if (!l || !mapa) return;
    mapa.setView([l.lat, l.lng], l.tipo === 'bairro' ? 14 : 12);
    if (marcadorTemp) { mapa.removeLayer(marcadorTemp); marcadorTemp = null; }
    let m = marcadoresLocal[l.id];
    if (!m) { // local fora do mapa (sem colportor): mostra um alfinete temporário
      m = marcadorTemp = L.marker([l.lat, l.lng], { icon: L.divIcon({ className: 'local-pin', html: `<span class="pin">📍<span>${esc(l.nome)}</span></span>`, iconSize: [0, 0] }) }).addTo(mapa);
      m.bindPopup(popupLocal(l));
    }
    setTimeout(() => m.openPopup(), 350);
    $('#mapa').scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  function renderLocais() {
    if (!S) return;
    preencherIrPara();
    renderResumoLocais();
    if (document.activeElement?.matches?.('[data-prev]')) return;
    const ehDir = Boolean(eu?.diretor);
    $('#gerirLocais').hidden = !ehDir;
    if (!ehDir) return;
    const sede = sedeCampanha();
    $('#locaisDica').textContent = ehDir
      ? (sede ? 'Em 🎒, informe quantos colportores ficarão em cada local: os bonecos aparecem no mapa. Para um local novo, use "Localizar" ou marque o ponto no mapa.' : 'Comece pela sede da campanha (Messejana): os trajetos dos líderes saem dela.')
      : 'A sede, as cidades e os bairros são cadastrados pelo Diretor.';
    const ordem = { sede: 0, cidade: 1, bairro: 2 };
    const termo = semAcentoL($('#buscaLocal').value);
    const lista = S.locais.slice().sort((a, b) => ordem[a.tipo] - ordem[b.tipo] || a.nome.localeCompare(b.nome, 'pt-BR'))
      .filter((l) => !termo || (termo === '🎒' ? l.previstos > 0 : semAcentoL(`${l.nome} ${l.tipoNome}`).includes(termo)));
    $('#listaLocais').innerHTML = lista.length ? lista.map((l) => {
      const qtd = S.colportores.filter((c) => c.localId === l.id).length;
      const dist = sede && l.tipo !== 'sede' ? ` · ${fmtKm(km(sede, l))} da sede` : '';
      const prevCtl = l.tipo === 'sede' ? '' : ehDir
        ? `<label class="prev-ctl" title="Colportores previstos neste local">🎒 <input type="number" min="0" max="50" value="${l.previstos || 0}" data-prev="${l.id}" aria-label="Colportores previstos em ${esc(l.nome)}" /></label>`
        : (l.previstos ? `<span class="chip">🎒 ${l.previstos} previsto${l.previstos === 1 ? '' : 's'}</span>` : '');
      return `<li class="${l.tipo === 'sede' ? 'local-sede' : ''}${l.previstos ? ' com-prev' : ''}"><div><b>${l.tipo === 'sede' ? '🏠' : l.tipo === 'bairro' ? '🏘️' : '🏙️'} ${esc(l.rotulo)}${l.info?.destaque ? ' <span class="chip warn">★ destaque</span>' : ''}${l.conferir ? ' <span class="chip warn" title="' + esc(l.conferir) + '">⚠️ conferir ponto</span>' : ''}</b><small>${esc(l.tipoNome)}${l.tipo !== 'sede' ? ` · ${qtd} colportor${qtd === 1 ? '' : 'es'}` : ''}${dist}</small></div>
        <div class="local-acoes">${prevCtl}${ehDir ? `<button class="link" data-editar-local="${l.id}">editar</button><button class="link" style="color:var(--bad)" data-remover-local="${l.id}">remover</button>` : ''}</div></li>`;
    }).join('') : `<li class="vazio">${termo ? 'Nenhum local encontrado.' : 'Nenhum local cadastrado ainda.'}</li>`;
  }

  /** Resumo: só os locais com colportor — quantos, quem é o líder e quanto venderam hoje. */
  function renderResumoLocais() {
    const sede = sedeCampanha();
    const com = S.locais.filter((l) => l.tipo !== 'sede' && temColportor(l))
      .map((l) => {
        const cs = S.colportores.filter((c) => c.localId === l.id);
        return { l, cs, hoje: cs.reduce((s, c) => s + c.hoje.valorPublico, 0) };
      })
      .sort((a, b) => b.hoje - a.hoje || a.l.nome.localeCompare(b.l.nome, 'pt-BR'));
    const totC = com.reduce((s, x) => s + Math.max(x.cs.length, x.l.previstos || 0), 0);
    $('#qtdLocais').textContent = com.length ? `${com.length} locais · ${totC} colportores` : '';
    const COR_SEG = { 'Casa em casa': 'azul', 'Indicação': 'verde', Agendista: 'roxo', Palestrante: 'laranja', 'Igrejas evangélicas': 'rosa', 'Comércio': 'teal' };
    $('#resumoLocais').innerHTML = (sede ? `<div class="tile" data-cor="indigo" style="margin-bottom:8px"><div class="t-rot">🏠 Sede · ${esc(sede.nome)}</div><div class="t-sub">ponto de saída das assistências</div></div>` : '')
      + (com.length ? com.map(({ l, cs, hoje }, i) => {
        const faltam = Math.max(0, (l.previstos || 0) - cs.length);
        return `<details class="local-grupo" data-cor="${CORES[i % CORES.length]}">
          <summary><span>📍 ${esc(l.nome)} <small class="dica">· ${cs.length} colportor${cs.length === 1 ? '' : 'es'}${faltam ? ` + ${faltam} prev.` : ''}${sede ? ` · ${fmtKm(km(sede, l))}` : ''}</small></span><b class="rl-val" style="margin-left:auto">${hoje ? brl0(hoje) : ''}</b></summary>
          <ul>${cs.sort((a, b) => a.nome.localeCompare(b.nome)).map((c) => `<li><span><b>${esc(c.nome)}</b>${c.hoje.vendas ? ` <small class="dica">· ${brl0(c.hoje.valorPublico)} hoje</small>` : ''}</span><span class="seg-chip" data-cor="${COR_SEG[c.segmento] || 'indigo'}">${esc(c.segmento || '—')}</span></li>`).join('') || '<li class="dica">Previstos, ainda sem colportor ligado.</li>'}
          <li><button class="link" data-local="${l.id}">🗺️ ver no mapa</button></li></ul>
        </details>`;
      }).join('')
        : `<p class="vazio">${eu?.diretor ? 'Abra "Sinalizar colportores" e informe quantos ficarão em cada cidade ou bairro.' : 'Os locais com colportores aparecem aqui.'}</p>`);
  }
  $('#resumoLocais').addEventListener('click', (e) => {
    const li = e.target.closest('[data-local]');
    if (!li) return;
    $('#irPara').value = li.dataset.local;
    $('#irPara').dispatchEvent(new Event('change'));
  });

  function mostrarPos() {
    $('#localPos').textContent = posNova ? `📍 Ponto marcado: ${posNova.lat.toFixed(4)}, ${posNova.lng.toFixed(4)}${posNova.achado ? ` — ${posNova.achado}` : ''}` : '';
  }
  $('#buscaLocal').oninput = () => renderLocais();
  $('#listaLocais').addEventListener('change', async (e) => {
    const inp = e.target.closest('[data-prev]');
    if (!inp) return;
    try { await post(`/api/locais/${inp.dataset.prev}/previstos`, { qtd: inp.value || 0 }); toast(Number(inp.value) ? `🎒 ${inp.value} colportor(es) previsto(s) — boneco no mapa.` : 'Local sem colportor previsto.'); }
    catch (err) { toast(err.message); }
  });
  // filtro rápido: só os locais com colportor
  $('#buscaLocal').placeholder = 'Buscar bairro ou cidade… (digite 🎒 para ver só os com colportor)';
  $('#formLocal').tipo.onchange = (e) => { $('#formLocal').cidade.hidden = e.target.value !== 'sede'; };
  $('#formLocal').cidade.hidden = true;
  // Localizar pelo nome (OpenStreetMap/Nominatim). Só o nome do lugar é enviado.
  $('#btnLocalizar').onclick = async () => {
    const f = $('#formLocal');
    const nome = f.nome.value.trim();
    if (!nome) { toast('Digite o nome do local.'); return; }
    const q = f.tipo.value === 'cidade' ? `${nome}, Ceará, Brasil` : `${nome}, ${f.cidade.value.trim() || 'Fortaleza'}, Ceará, Brasil`;
    try {
      $('#btnLocalizar').disabled = true;
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&accept-language=pt-BR&q=${encodeURIComponent(q)}`);
      const [r] = await res.json();
      if (!r) { toast('Não encontrei esse lugar. Marque o ponto no mapa.'); return; }
      posNova = { lat: Number(r.lat), lng: Number(r.lon), achado: r.display_name.split(',').slice(0, 3).join(',') };
      mostrarPos();
      if (mapa) mapa.setView([posNova.lat, posNova.lng], f.tipo.value === 'bairro' ? 14 : 12);
    } catch { toast('Sem conexão para localizar. Marque o ponto no mapa.'); }
    finally { $('#btnLocalizar').disabled = false; }
  };
  $('#btnMarcarMapa').onclick = () => {
    if (!mapa) { toast('O mapa ainda está carregando.'); return; }
    marcandoNoMapa = true;
    $('#mapa').classList.add('marcando');
    $('#mapa').scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('Toque no mapa onde fica o local.');
    mapa.once('click', (ev) => {
      marcandoNoMapa = false;
      $('#mapa').classList.remove('marcando');
      posNova = { lat: ev.latlng.lat, lng: ev.latlng.lng };
      mostrarPos();
      $('#formLocal').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };
  $('#formLocal').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    if (!posNova) { toast('Use "Localizar" ou "Marcar no mapa" antes de salvar.'); return; }
    try {
      await post('/api/locais', { id: f.dataset.id || undefined, tipo: f.tipo.value, nome: f.nome.value, cidade: f.cidade.value, lat: posNova.lat, lng: posNova.lng });
      toast('📍 Local salvo.');
      f.reset(); f.dataset.id = ''; f.cidade.hidden = true; posNova = null; mostrarPos();
    } catch (err) { toast(err.message); }
  };
  $('#listaLocais').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-editar-local]');
    if (ed) {
      const l = S.locais.find((x) => x.id === ed.dataset.editarLocal);
      const f = $('#formLocal');
      f.tipo.value = l.tipo; f.nome.value = l.nome; f.cidade.value = l.cidade || ''; f.cidade.hidden = l.tipo !== 'sede';
      f.dataset.id = l.id; posNova = { lat: l.lat, lng: l.lng }; mostrarPos();
      f.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const rm = e.target.closest('[data-remover-local]');
    if (rm) {
      const l = S.locais.find((x) => x.id === rm.dataset.removerLocal);
      if (!confirm(`Remover ${l.rotulo}?`)) return;
      try { await post(`/api/locais/${l.id}/remover`); toast('Local removido.'); } catch (err) { toast(err.message); }
    }
  });

  // ---------- Escala de assistência ----------
  let escSemana = null;
  let escLiderSel = null;
  let escEscolhido = false; // o líder abre na própria escala até escolher outra
  let escDiaSel = null;
  const podeEditar = (liderId) => Boolean(eu?.gestor) && (eu.gestor.perfil === 'diretor' || eu.gestor.id === liderId);

  function renderEscala() {
    if (!S) return;
    if (escSemana == null) escSemana = S.semanaAtual;
    const ls = lideresOrd();
    const meuLider = eu?.gestor?.perfil === 'lider' ? eu.gestor.id : null;
    if (!escEscolhido && meuLider) escLiderSel = meuLider;
    if (escLiderSel === null || (escLiderSel !== 'todos' && !ls.some((l) => l.id === escLiderSel))) escLiderSel = meuLider || 'todos';
    const sel = $('#escLider');
    const opts = '<option value="todos">Todos os líderes</option>' + ls.map((l) => `<option value="${l.id}">${esc(l.nome)}</option>`).join('');
    if (sel.dataset.k !== opts) { sel.innerHTML = opts; sel.dataset.k = opts; }
    sel.value = escLiderSel;
    const dias = DIAS_CURTOS.map((_, i) => addDias(escSemana, i));
    $('#semTitulo').textContent = `${fmtDia(dias[0])} a ${fmtDia(dias[5])}`;
    $('#escInfo').innerHTML = !eu?.gestor
      ? 'Para montar a escala, <button class="link" data-ir="cadastro">entre como Líder</button>.'
      : eu.gestor.perfil === 'diretor' ? 'Diretor: vê e ajusta a escala de todos os líderes.' : `Você: Líder ${esc(primeiro(eu.gestor.nome))}.`;
    const el = $('#escConteudo');
    if (!ls.length) {
      el.innerHTML = '<p class="vazio">Nenhum líder cadastrado ainda. Os líderes se cadastram na aba Cadastro, com o perfil Líder.</p>';
      return;
    }
    const resumoLideres = ls.map((l) => {
      let tot = 0; let feitas = 0; let kmS = 0;
      for (const d of dias) { const r = roteiro(l.id, d); tot += r.pernas.length; feitas += r.pernas.filter((p) => p.status === 'realizada').length; kmS += r.total; }
      const pc = tot ? feitas / tot : 0;
      return `<div class="assist-card" style="--cor:${corLider(l.id)};--cor-bg:color-mix(in srgb, ${corLider(l.id)} 14%, transparent)">
        <div class="ad"><b>${feitas}</b><small>de ${tot}</small></div>
        <div style="flex:1"><b>🧭 ${esc(l.nome)}</b><div class="mini-barra" style="--cor:${corLider(l.id)}"><i style="width:${pc * 100}%"></i></div><small class="dica">${tot ? `${Math.round(pc * 100)}% das visitas feitas · ${fmtKm(kmS)} na semana` : 'sem visitas na semana'}</small></div>
      </div>`;
    }).join('');
    if (escLiderSel === 'todos') {
      escDiaSel = null;
      el.innerHTML = `<div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr));margin-bottom:12px">${resumoLideres}</div><div class="tabela-wrap"><table class="tab-escala">
        <thead><tr><th>Líder</th>${dias.map((d, i) => `<th>${DIAS_CURTOS[i]} ${fmtDia(d)}</th>`).join('')}<th>Semana</th></tr></thead>
        <tbody>${ls.map((l) => {
          let kmSem = 0; let tot = 0; let feitas = 0;
          const cels = dias.map((d) => {
            const r = roteiro(l.id, d);
            kmSem += r.total; tot += r.pernas.length; feitas += r.pernas.filter((p) => p.status === 'realizada').length;
            return `<td>${r.pernas.map((p) => `${p.status === 'realizada' ? '✅' : '🎒'} ${esc(primeiro(p.colportor?.nome))} <small>${esc(p.turno)}</small>`).join('<br>') || '<small>—</small>'}${r.pernas.length ? `<br><small>${fmtKm(r.total)}</small>` : ''}</td>`;
          }).join('');
          return `<tr><td><button class="link" data-ver-lider="${l.id}" style="display:flex;gap:6px;align-items:center;color:var(--text)"><i class="ponto-lider" style="background:${corLider(l.id)}"></i><b>${esc(l.nome)}</b></button></td>${cels}<td><b>${tot}</b> visitas<br><small>${feitas} feitas · ${fmtKm(kmSem)}</small></td></tr>`;
        }).join('')}</tbody></table></div>`;
      return;
    }
    // um líder: cartões por dia
    const lid = escLiderSel;
    const hojeK = S.hoje;
    if (!escDiaSel || !dias.includes(escDiaSel)) escDiaSel = dias.includes(hojeK) ? hojeK : (dias.find((d) => S.escala.some((v) => v.liderId === lid && v.dia === d)) || dias[1]);
    const editar = podeEditar(lid);
    // Os líderes saem com todos: primeiro quem está há mais tempo sem assistência (prioridade)
    const ultimaAssist = {};
    for (const v of S.escala) if (v.status === 'realizada' && v.dia <= hojeK && (!ultimaAssist[v.colportorId] || v.dia > ultimaAssist[v.colportorId])) ultimaAssist[v.colportorId] = v.dia;
    const diasSem = (c) => (ultimaAssist[c.id] ? Math.round((Date.parse(`${hojeK}T12:00:00Z`) - Date.parse(`${ultimaAssist[c.id]}T12:00:00Z`)) / 864e5) : Infinity);
    const prioridade = S.colportores.slice().sort((a, b) => diasSem(b) - diasSem(a) || a.nome.localeCompare(b.nome));
    const rotUlt = (c) => { const d = diasSem(c); return d === Infinity ? 'sem assistência ainda' : d === 0 ? 'assistência hoje' : `última há ${d} dia${d === 1 ? '' : 's'}`; };
    const opcoesColp = `<option value="">Colportor… (prioridade: há mais tempo sem assistência)</option>${prioridade.map((c) => `<option value="${c.id}">${diasSem(c) >= 7 ? '⚠️ ' : ''}${esc(c.nome)} — ${rotUlt(c)}</option>`).join('')}`;
    const digitandoEsc = guardarDigitando();
    el.innerHTML = `<div class="dias-escala">${dias.map((d, i) => {
      const r = roteiro(lid, d);
      const PAR = [['--c-azul', '--c-indigo'], ['--c-teal', '--c-azul'], ['--c-verde', '--c-teal'], ['--c-roxo', '--c-rosa'], ['--c-laranja', '--c-rosa'], ['--c-indigo', '--c-roxo']][i];
      return `<div class="dia-card${d === hojeK ? ' hoje' : ''}${d === escDiaSel ? ' selecionado' : ''}" style="--cor:var(${PAR[0]});--cor2:var(${PAR[1]})">
        <div class="dia-topo" data-dia="${d}" title="Ver o trajeto no mapa"><div><b>${['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'][i]}</b> <small>${fmtDia(d)}</small></div><span class="km">${r.pernas.length ? `🗺️ ${fmtKm(r.total)}` : ''}</span></div>
        ${r.pernas.map((p, n) => `
          <div class="visita${p.status === 'realizada' ? ' feita' : ''}">
            ${editar ? `<input type="checkbox" data-feita="${p.id}" ${p.status === 'realizada' ? 'checked' : ''} title="Marcar como realizada" />` : (p.status === 'realizada' ? '✅' : '🎒')}
            <div class="vt"><b>${esc(p.colportor?.nome || '—')}</b><small>${esc(p.colportor?.regiao || '')} · ${esc(p.turno)} · ${n === 0 ? (r.sede ? 'da sede' : '') : 'do anterior'} ${n === 0 && !r.sede ? '' : fmtKm(p.km)}</small>
              ${p.status === 'realizada' || d <= hojeK ? (editar && d <= hojeK
                ? `<label class="valor-assist">💰 Vendemos juntos (R$) <input inputmode="decimal" placeholder="ex.: 350,00" data-valor-assist="${p.id}" value="${valorTxt(p.valorLider)}" /></label>`
                : (p.valorLider != null ? `<small class="valor-assist-lido">💰 Vendemos juntos: <b>${brl(p.valorLider)}</b></small>` : '')) : ''}</div>
            ${editar ? `<button class="rem" data-rem="${p.id}" aria-label="Tirar da escala">×</button>` : ''}
          </div>`).join('')}
        ${r.pernas.length ? `<small class="dica">${r.sede ? `Volta à sede ${fmtKm(r.volta)}` : 'Cadastre a sede para somar a ida e a volta.'}</small>` : `<small class="dica">Sem visitas.${editar && d <= hojeK ? ' Escolha com quem saiu e toque ＋; depois informe 💰 quanto venderam juntos.' : ''}</small>`}
        ${editar ? `<form class="add-visita" data-add="${d}">
          <select name="colportorId" required>${opcoesColp}</select>
          <select name="turno">${S.turnos.map((t) => `<option>${t}</option>`).join('')}</select>
          <button class="btn primario pequeno" aria-label="Adicionar visita">＋</button>
        </form>` : ''}
      </div>`;
    }).join('')}</div>`;
    restaurarDigitando(digitandoEsc);
    if (mapa) atualizarMarcadores();
  }

  $('#escLider').onchange = (e) => { escEscolhido = true; escLiderSel = e.target.value; escDiaSel = null; renderEscala(); if (mapa) { atualizarMarcadores(); focarRota(); } };
  $('#semAnt').onclick = () => { escSemana = addDias(escSemana, -7); escDiaSel = null; renderEscala(); };
  $('#semProx').onclick = () => { escSemana = addDias(escSemana, 7); escDiaSel = null; renderEscala(); };
  function focarRota() {
    if (!mapa || !camadaRota) return;
    const b = L.latLngBounds([]);
    camadaRota.eachLayer((l) => l.getLatLngs && b.extend(l.getBounds()));
    if (b.isValid()) mapa.fitBounds(b, { padding: [50, 50], maxZoom: 10 });
  }
  $('#escConteudo').addEventListener('click', async (e) => {
    const dia = e.target.closest('[data-dia]');
    if (dia) { escDiaSel = dia.dataset.dia; renderEscala(); if (mapa) { atualizarMarcadores(); focarRota(); $('#mapa').scrollIntoView({ behavior: 'smooth', block: 'center' }); } return; }
    const ver = e.target.closest('[data-ver-lider]');
    if (ver) { escLiderSel = ver.dataset.verLider; escDiaSel = null; renderEscala(); return; }
    const rem = e.target.closest('[data-rem]');
    if (rem) { try { await post(`/api/escala/${rem.dataset.rem}/remover`); } catch (err) { toast(err.message); } }
  });
  // Líder relata quanto vendeu junto (acompanhamento interno; não conta para a meta da campanha)
  async function salvarValorAssist(inp) {
    try {
      const r = await post(`/api/escala/${inp.dataset.valorAssist || inp.dataset.valorHist}/valor`, { valor: inp.value });
      toast(r.valor != null ? `💰 Assistência: ${brl(r.valor)} relatados (acompanhamento do líder; não entra na meta da campanha).` : 'Valor da assistência apagado.');
    } catch (err) { toast(err.message); }
  }
  document.addEventListener('change', (e) => { const inp = e.target.closest('[data-valor-assist],[data-valor-hist]'); if (inp) salvarValorAssist(inp); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.closest('[data-valor-assist],[data-valor-hist]')) { e.preventDefault(); e.target.blur(); } });
  $('#escConteudo').addEventListener('change', async (e) => {
    const f = e.target.closest('[data-feita]');
    if (!f) return;
    try { await post(`/api/escala/${f.dataset.feita}/status`, { status: f.checked ? 'realizada' : 'planejada' }); toast(f.checked ? '✅ Assistência feita. Agora informe quanto vocês venderam juntos.' : 'Assistência voltou para planejada.'); }
    catch (err) { f.checked = !f.checked; toast(err.message); }
  });
  $('#escConteudo').addEventListener('submit', async (e) => {
    const f = e.target.closest('[data-add]');
    if (!f) return;
    e.preventDefault();
    const dados = new FormData(f);
    try {
      await post('/api/escala', { liderId: escLiderSel, dia: f.dataset.add, colportorId: dados.get('colportorId'), turno: dados.get('turno') });
      escDiaSel = f.dataset.add;
      toast('🗓️ Visita adicionada à escala.');
    } catch (err) { toast(err.message); }
  });

  // ---------- Mapa: líderes hoje (acompanhamento) com mini evolução ----------
  function miniLinha(serie, cor) {
    const pts = serie.slice(-14);
    if (pts.length < 2) return '';
    const W = 96; const H = 30; const max = Math.max(1, ...pts.map((p) => p.valor));
    const x = (i) => (i / (pts.length - 1)) * (W - 4) + 2;
    const y = (v) => H - 3 - (v / max) * (H - 6);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.valor).toFixed(1)}`).join(' ');
    const u = pts.length - 1;
    return `<svg class="mini-linha" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Vendas por dia nos últimos 14 dias">
      <path d="${d}" fill="none" stroke="${cor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(u)}" cy="${y(pts[u].valor)}" r="3" fill="${cor}"/></svg>`;
  }
  function renderLideresHoje() {
    if (!S) return;
    const el = $('#lideresHoje');
    if (!S.lideres.length) { el.innerHTML = '<li class="vazio">Os líderes aparecem aqui depois de cadastrados.</li>'; return; }
    const ordem = S.lideres.slice().sort((a, b) => b.hoje.valorPublico - a.hoje.valorPublico || b.campanha.valorPublico - a.campanha.valorPublico);
    el.innerHTML = ordem.map((l, i) => {
      const cor = corLider(l.id);
      const ontem = l.serie.at(-2)?.valor || 0;
      const delta = ontem ? (l.hoje.valorPublico - ontem) / ontem : null;
      return `<li style="--cor:${cor}">
        <div class="lh-nome"><span class="lh-pos">${l.hoje.valorPublico > 0 ? ['🥇', '🥈', '🥉'][i] || `${i + 1}º` : `${i + 1}º`}</span><div><b>${esc(l.nome)}</b><small>${l.colportores} colportor${l.colportores === 1 ? '' : 'es'} · campanha ${brl0(l.campanha.valorPublico)}</small></div></div>
        <div class="lh-dir">
          <div class="lh-val"><b>${brl0(l.hoje.valorPublico)}</b><small>${l.hoje.vendas} vendas${delta != null ? ` · <span class="${delta >= 0 ? 'sobe' : 'desce'}">${delta >= 0 ? '▲' : '▼'}${Math.abs(Math.round(delta * 100))}%</span>` : ''}</small></div>
        </div>
        <div class="lh-mini">${miniLinha(l.serie, cor)}<small>últimos 14 dias</small></div>
      </li>`;
    }).join('');
  }

  // ---------- Tela Líderes: ranking, evolução e assistências ----------
  let modoEvol = 'acumulado';
  $('#segEvol').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    modoEvol = b.dataset.m;
    $$('#segEvol button').forEach((x) => x.classList.toggle('ativo', x === b));
    renderLideres();
  };

  function renderLideres() {
    if (!S) return;
    const L_ = S.lideres;
    const med = ['🥇', '🥈', '🥉'];
    const podeMeta = (l) => !SB || eu?.gestor?.perfil === 'diretor' || eu?.gestor?.id === l.id;
    const semanaDias = DIAS_CURTOS.map((_, k) => addDias(S.semanaAtual, k));
    const anel = (pct, cor) => {
      const r = 34; const c = 2 * Math.PI * r; const p = Math.max(0, Math.min(1, pct || 0));
      return `<svg class="lm-anel" viewBox="0 0 84 84" aria-hidden="true"><circle cx="42" cy="42" r="${r}" class="lm-trilho"/><circle cx="42" cy="42" r="${r}" class="lm-prog" stroke-dasharray="${(c * p).toFixed(1)} ${c.toFixed(1)}"/></svg><b class="lm-pct">${Math.round((pct || 0) * 100)}%</b>`;
    };
    // atualização em tempo real não fecha o formulário de meta aberto
    const aberto = $('#lCards .lm-form:not([hidden])');
    const manter = aberto ? { id: aberto.dataset.formLider, valor: aberto.valor.value, foco: document.activeElement === aberto.valor } : null;
    $('#lCards').innerHTML = L_.length ? L_.map((l) => {
      const cor = corLider(l.id);
      const h = l.historico || { feitas: 0, valor: 0 };
      const vendido = h.valor || 0;
      const media = h.relatadas ? vendido / h.relatadas : 0;
      const km = semanaDias.reduce((t, d) => t + roteiro(l.id, d).total, 0);
      const falta = l.metaAssist ? Math.max(0, l.metaAssist - vendido) : 0;
      const bateu = l.metaAssist && vendido >= l.metaAssist;
      const editar = podeMeta(l) ? `<button class="lm-edit" data-meta-lider="${esc(l.id)}" type="button">${l.metaAssist ? '✏️ editar' : '＋ definir meta'}</button>` : '';
      return `
      <article class="cartao lider-card" style="--cor:${cor}">
        <header class="lider-topo">
          <div class="avatar">${esc(l.nome.split(' ').filter(Boolean).slice(0, 1).concat(l.nome.split(' ').filter(Boolean).slice(-1)).map((x) => x[0]).join(''))}</div>
          <div><b>${esc(l.nome)}</b><small>Líder${l.regiao ? ` · ${esc(l.regiao)}` : ''} · sai com todos os colportores</small></div>
        </header>

        <section class="lm-hero${bateu ? ' bateu' : ''}">
          <div class="lm-cab"><span class="lm-rot">🎯 Meta de assistência</span>${editar}</div>
          ${l.metaAssist ? `
          <div class="lm-linha">
            <div class="lm-anel-box">${anel(l.pctAssist, cor)}</div>
            <div class="lm-num">
              <div class="lm-val">${brl(vendido)}</div>
              <div class="lm-sub">de <b>${brl0(l.metaAssist)}</b> · ${bateu ? '<b>meta batida! 🎉</b>' : `faltam <b>${brl0(falta)}</b>`}</div>
            </div>
          </div>` : `
          <div class="lm-vazio"><div class="lm-val">${brl(vendido)}</div><div class="lm-sub">vendidos juntos nas assistências (relatado pelo líder)${podeMeta(l) ? ' · defina a meta para acompanhar' : ' · sem meta definida'}</div></div>`}
          <div class="lm-chips"><span>🤝 <b>${h.feitas}</b> assistência${h.feitas === 1 ? '' : 's'}</span><span>📊 média <b>${brl0(media)}</b></span>${h.aRelatar ? `<span class="lm-alerta">⏳ <b>${h.aRelatar}</b> a relatar</span>` : ''}</div>
          <form class="lm-form" data-form-lider="${esc(l.id)}" hidden>
            <label>Meta de vendas nas assistências (preço colportor)
              <input name="valor" inputmode="decimal" placeholder="ex.: 15000" value="${l.metaAssist ? String(l.metaAssist).replace('.', ',') : ''}"/></label>
            <div class="lm-botoes"><button type="submit" class="btn primario">Salvar meta</button><button type="button" class="link" data-cancelar>cancelar</button>${l.metaAssist ? '<button type="button" class="link" data-tirar>tirar meta</button>' : ''}</div>
          </form>
        </section>

        <div class="lider-grade">
          <div><span>📅 Nesta semana</span><b>${brl0(l.semanaAssist?.valor || 0)}</b><small>vendido juntos · ${l.semanaAssist?.feitas || 0} feita${(l.semanaAssist?.feitas || 0) === 1 ? '' : 's'}</small></div>
          <div><span>🗓️ Escala da semana</span><b>${l.assist.realizadas}/${l.assist.planejadas}</b><small>feitas${km ? ` · ${fmtKm(km)}` : ''}</small></div>
          <div><span>☀️ Hoje</span>${l.hojeAssist?.length ? `<b class="lg-nomes">${l.hojeAssist.map((x) => esc(nomeSobrenome(x.colportor))).join(', ')}</b><small>${l.hojeAssist.map((x) => `${esc(x.turno)}${x.status === 'realizada' ? (x.valorLider != null ? ` ✓ ${brl0(x.valorLider)}` : ' ✓') : ''}`).join(' · ')}</small>` : '<b>—</b><small>sem assistência marcada</small>'}</div>
          <div><span>🏆 Melhor assistência</span>${l.melhor ? `<b>${brl0(l.melhor.valor)}</b><small>${esc(nomeSobrenome(l.melhor.colportor))} · ${rotDia(l.melhor.dia)}</small>` : '<b>—</b><small>ainda sem vendas</small>'}</div>
        </div>
      </article>`;
    }).join('') : '<div class="cartao"><p class="vazio">Nenhum líder cadastrado ainda. Os líderes se cadastram na aba Cadastro (perfil Líder).</p></div>';
    if (manter) {
      const f = $(`[data-form-lider="${manter.id}"]`);
      if (f) { f.hidden = false; f.valor.value = manter.valor; if (manter.foco) f.valor.focus(); }
    }

    // legenda (sempre presente com 2+ séries) e gráfico de linhas
    const series = L_.slice().sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    $('#lLegenda').innerHTML = series.length > 1 ? series.map((l) => `<span><i style="background:${corLider(l.id)}"></i>${esc(l.nome)}</span>`).join('') : '';
    // o gráfico usa a largura real do cartão (letras legíveis no celular)
    const largura = Math.max(300, Math.round($('#lGrafico').clientWidth || 640));
    $('#lGrafico').innerHTML = series.length ? graficoLinhas(series, largura) : '';
    ativarMira(series, largura);

    // histórico: por líder, total de assistências feitas e vendas nesses dias
    const digitandoHist = guardarDigitando();
    $('#lHistorico').innerHTML = L_.length ? series.map((l) => {
      const h = l.historico || { feitas: 0, lista: [] };
      const cor = corLider(l.id);
      return `<details class="local-grupo" style="--cor:${cor};--cor-bg:color-mix(in srgb, ${cor} 13%, transparent)"${L_.length === 1 ? ' open' : ''}>
        <summary><span>🧭 ${esc(l.nome)}</span><span style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
          <span class="status-pill neutro">${h.feitas} assistência${h.feitas === 1 ? '' : 's'}</span>
          <span class="status-pill bom">${brl0(h.valor || 0)} juntos</span>${h.aRelatar ? `<span class="status-pill alerta">⏳ ${h.aRelatar} a relatar</span>` : ''}</span></summary>
        <ul>${h.lista.length ? h.lista.map((x) => `<li class="hist-item"><span><b>${esc(x.colportor)}</b> <small class="dica">· ${rotDia(x.dia)} · ${esc(x.turno)}</small>
            <small class="dica hist-colp">colportor relatou no dia: ${x.vendas ? `${brl(x.valor)} · ${x.vendas} venda(s)` : 'sem venda'}</small></span>
          <span class="hist-lider">${podeMeta(l) && x.id
            ? `<label class="valor-assist">💰 juntos <input inputmode="decimal" placeholder="R$ 0,00" data-valor-hist="${esc(x.id)}" value="${valorTxt(x.valorLider)}" /></label> <button class="link ap-remover" data-remover-assist="${esc(x.id)}" title="apagar esta assistência" type="button">✕</button>`
            : (x.valorLider != null ? `<b>${brl(x.valorLider)}</b> <small class="dica">juntos</small>` : '<small class="dica">⏳ a relatar</small>')}</span></li>`).join('')
          : '<li class="dica">Nenhuma assistência marcada como feita ainda. Na escala (aba Mapa), marque ✓ quando a visita acontecer.</li>'}
        ${h.relatadas ? `<li><span class="dica">Média por assistência relatada</span><b>${brl((h.valor || 0) / h.relatadas)}</b></li>` : ''}</ul>
      </details>`;
    }).join('') : '<p class="vazio">Os líderes aparecem aqui depois de cadastrados.</p>';
    restaurarDigitando(digitandoHist);
    renderAssistPassada();
  }

  // ----- Assistência passada (não marcada na escala): data + com quem saiu -----
  function renderAssistPassada() {
    const box = $('#boxAssistPassada');
    const ls = S.lideres || [];
    const eLider = eu?.gestor?.perfil === 'lider';
    const pode = ls.length && (!SB || eu?.gestor?.perfil === 'diretor' || eLider);
    box.hidden = !pode;
    if (!pode) return;
    const f = $('#formAssistPassada');
    $('#apLiderLbl').hidden = eLider;
    const optsL = ls.map((l) => `<option value="${esc(l.id)}">${esc(l.nome)}</option>`).join('');
    if (f.liderId.dataset.k !== optsL) { const v = f.liderId.value; f.liderId.innerHTML = optsL; f.liderId.dataset.k = optsL; if (v) f.liderId.value = v; }
    if (eLider) f.liderId.value = eu.gestor.id;
    const op = (c) => `<option value="${esc(c.id)}">${esc(c.nome)}</option>`;
    const optsC = '<option value="">Escolha o colportor</option>' + S.colportores.slice().sort((a, b) => a.nome.localeCompare(b.nome)).map(op).join('');
    if (f.colportorId.dataset.k !== optsC) { const v = f.colportorId.value; f.colportorId.innerHTML = optsC; f.colportorId.dataset.k = optsC; f.colportorId.value = v; }
    f.dia.max = S.hoje; f.dia.min = S.campanha?.inicio || '';
  }
  $('#formAssistPassada').liderId.addEventListener('change', renderAssistPassada);
  $('#formAssistPassada').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await post('/api/escala', { liderId: f.liderId.value, dia: f.dia.value, colportorId: f.colportorId.value, turno: f.turno.value, realizada: true, valorLider: f.valorLider.value });
      const nome = S.colportores.find((c) => c.id === f.colportorId.value)?.nome || '';
      toast(`✓ Assistência de ${rotDia(f.dia.value)} com ${nomeSobrenome(nome)} registrada no histórico.`);
      f.dia.value = ''; f.colportorId.value = ''; f.valorLider.value = '';
    } catch (err) { toast(err.message); }
  });
  $('#lHistorico').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-remover-assist]'); if (!b) return;
    if (!confirm('Apagar esta assistência do histórico?')) return;
    try { await post(`/api/escala/${b.dataset.removerAssist}/remover`, {}); toast('Assistência apagada.'); } catch (err) { toast(err.message); }
  });

  // Meta de assistência: abrir, salvar e tirar (o próprio Líder ou o Diretor)
  $('#lCards').addEventListener('click', async (e) => {
    const ab = e.target.closest('[data-meta-lider]');
    if (ab) { const f = $(`[data-form-lider="${ab.dataset.metaLider}"]`); f.hidden = !f.hidden; if (!f.hidden) f.valor.focus(); return; }
    const form = e.target.closest('.lm-form'); if (!form) return;
    if (e.target.matches('[data-cancelar]')) { form.hidden = true; return; }
    if (e.target.matches('[data-tirar]')) {
      try { await post(`/api/lideres/${form.dataset.formLider}/meta`, { valor: '' }); toast('Meta de assistência retirada.'); } catch (err) { toast(err.message); }
    }
  });
  $('#lCards').addEventListener('submit', async (e) => {
    const form = e.target.closest('.lm-form'); if (!form) return;
    e.preventDefault();
    try {
      const r = await post(`/api/lideres/${form.dataset.formLider}/meta`, { valor: form.valor.value });
      form.hidden = true;
      toast(r.meta ? `🎯 Meta de assistência: ${brl(r.meta)}` : 'Meta de assistência retirada.');
     
    } catch (err) { toast(err.message); }
  });

  function graficoLinhas(series, W = 640) {
    const H = W < 500 ? 230 : 260; const pl = 46; const pr = 86; const pt = 14; const pb = 26;
    const campo = modoEvol === 'acumulado' ? 'acumulado' : 'valor';
    const n = Math.max(...series.map((s) => s.serie.length));
    const max = Math.max(1, ...series.flatMap((s) => s.serie.map((p) => p[campo])));
    const mag = 10 ** Math.floor(Math.log10(max / 4)); const passo = Math.ceil(max / 4 / mag) * mag; const ymax = passo * 4;
    const x = (i) => pl + (n > 1 ? (i / (n - 1)) * (W - pl - pr) : 0);
    const y = (v) => pt + (1 - v / ymax) * (H - pt - pb);
    const curto = (v) => (v >= 1000 ? `${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : Math.round(v).toLocaleString('pt-BR'));
    const datas = series[0].serie.map((p) => p.dia);
    const passoX = W < 500 ? 14 : 7;
    const marcasX = [0, ...datas.map((_, i) => i).filter((i) => i > 0 && i < n - 1 && i % passoX === 0 && n - 1 - i > 3), n - 1];
    // rótulos no fim das linhas, afastados para não se sobreporem
    const fins = series.map((s) => ({ s, v: s.serie.at(-1)?.[campo] || 0 })).map((f) => ({ ...f, y: y(f.v) })).sort((a, b) => a.y - b.y);
    for (let i = 1; i < fins.length; i++) if (fins[i].y - fins[i - 1].y < 14) fins[i].y = fins[i - 1].y + 14;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolução das vendas dos líderes">
      ${[0, 1, 2, 3, 4].map((k) => `<line x1="${pl}" x2="${W - pr}" y1="${y(k * passo)}" y2="${y(k * passo)}" class="${k ? 'grade' : 'eixo'}"/><text x="${pl - 6}" y="${y(k * passo) + 3}" text-anchor="end">${curto(k * passo)}</text>`).join('')}
      ${marcasX.map((i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${fmtDia(datas[i])}</text>`).join('')}
      ${series.map((s) => `<path class="linha" stroke="${corLider(s.id)}" d="${s.serie.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[campo]).toFixed(1)}`).join(' ')}"/>`).join('')}
      ${series.map((s) => { const u = s.serie.length - 1; return `<circle class="ponto" cx="${x(u)}" cy="${y(s.serie[u]?.[campo] || 0)}" r="4.5" fill="${corLider(s.id)}"/>`; }).join('')}
      ${fins.map((f) => `<text class="rotulo-fim" x="${W - pr + 8}" y="${f.y + 4}">${esc(primeiro(f.s.nome))} ${curto(f.v)}</text>`).join('')}
      <g class="mira-g" style="display:none"><line class="mira" y1="${pt}" y2="${H - pb}"/>${series.map((s) => `<circle class="ponto" r="4.5" fill="${corLider(s.id)}" data-s="${s.id}"/>`).join('')}</g>
      <rect class="alvo-mira" x="${pl}" y="${pt}" width="${W - pl - pr}" height="${H - pt - pb}" fill="transparent"/>
    </svg><div class="tooltip" hidden></div>`;
  }

  /** Mira (crosshair) + tooltip com o valor de cada líder no dia. */
  function ativarMira(series, W = 640) {
    const box = $('#lGrafico'); const svg = box.querySelector('svg'); if (!svg) return;
    const alvo = svg.querySelector('.alvo-mira'); const g = svg.querySelector('.mira-g'); const tip = box.querySelector('.tooltip');
    const campo = modoEvol === 'acumulado' ? 'acumulado' : 'valor';
    const n = Math.max(...series.map((s) => s.serie.length));
    const pl = 46; const pr = 86; const H = W < 500 ? 230 : 260; const pt = 14; const pb = 26;
    const max = Math.max(1, ...series.flatMap((s) => s.serie.map((p) => p[campo])));
    const mag = 10 ** Math.floor(Math.log10(max / 4)); const ymax = Math.ceil(max / 4 / mag) * mag * 4;
    const y = (v) => pt + (1 - v / ymax) * (H - pt - pb);
    const mostrar = (ev) => {
      const pt0 = svg.createSVGPoint();
      const t = ev.touches ? ev.touches[0] : ev;
      pt0.x = t.clientX; pt0.y = t.clientY;
      const p = pt0.matrixTransform(svg.getScreenCTM().inverse());
      const i = Math.max(0, Math.min(n - 1, Math.round(((p.x - pl) / (W - pl - pr)) * (n - 1))));
      const xi = pl + (n > 1 ? (i / (n - 1)) * (W - pl - pr) : 0);
      g.style.display = '';
      g.querySelector('.mira').setAttribute('x1', xi); g.querySelector('.mira').setAttribute('x2', xi);
      g.querySelectorAll('circle').forEach((c) => { const s = series.find((x) => x.id === c.dataset.s); c.setAttribute('cx', xi); c.setAttribute('cy', y(s.serie[i]?.[campo] || 0)); });
      const linhas = series.map((s) => ({ s, v: s.serie[i]?.[campo] || 0 })).sort((a, b) => b.v - a.v);
      tip.innerHTML = `<b>${new Date(series[0].serie[i].dia + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })}</b> <small>${campo === 'acumulado' ? 'acumulado' : 'no dia'} · nas assistências</small>${linhas.map((l) => `<br><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${corLider(l.s.id)}"></span> ${esc(primeiro(l.s.nome))}: <b>${brl0(l.v)}</b>`).join('')}`;
      tip.hidden = false;
      const r = box.getBoundingClientRect();
      const px = (xi / W) * r.width;
      tip.style.left = `${Math.min(r.width - 195, Math.max(0, px + 10))}px`;
    };
    const esconder = () => { g.style.display = 'none'; tip.hidden = true; };
    alvo.addEventListener('mousemove', mostrar);
    alvo.addEventListener('touchstart', mostrar, { passive: true });
    alvo.addEventListener('touchmove', mostrar, { passive: true });
    alvo.addEventListener('mouseleave', esconder);
  }

  // ---------- Avaliações das assistências: SIGILOSO (só o Diretor; vem do servidor só com login de Diretor) ----------
  let avVersao = -1;
  let avDados = null;
  async function renderAvaliacoes() {
    const card = $('#cardAvaliacoes');
    if (!eu?.diretor) { card.hidden = true; avDados = null; avVersao = -1; $('#avLista').innerHTML = ''; $('#avResumo').innerHTML = ''; return; }
    card.hidden = false;
    if (S && S.avaliacoesVersao !== avVersao) {
      avVersao = S.avaliacoesVersao;
      try {
        const res = await chamar('/api/avaliacoes');
        if (!res.ok) { card.hidden = true; return; }
        avDados = await res.json();
      } catch { return; }
    }
    if (!avDados) return;
    const est = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
    const fmt = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
    $('#avResumo').innerHTML = (avDados.resumo.length ? avDados.resumo.map((r) => `
      <div style="--cor:${corLider(r.liderId)}">${esc(r.lider)}<b><span class="estrelas">${est(Math.round(r.media))}</span> ${r.media.toLocaleString('pt-BR')}</b>${r.total} avaliação(ões)${r.ocorrencias ? ` · <span style="color:var(--bad);font-weight:700">${r.ocorrencias} ocorrência(s)</span>` : ''}</div>`).join('') : '')
      + `<div style="--cor:var(--l0)">Aguardando resposta<b>${avDados.pendentes}</b>assistência(s) ainda sem avaliação</div>`;
    $('#avLista').innerHTML = avDados.itens.length ? avDados.itens.map((a) => `
      <li>
        <div class="topo-av"><span><i class="ponto-lider" style="background:${corLider(a.liderId)}"></i> <b>${esc(a.lider)}</b> → ${esc(a.colportor)}</span><span class="dica">${fmt(a.dia)}</span></div>
        <div class="estrelas">${est(a.estrelas)}</div>
        ${a.comentario ? `<div class="coment">💬 ${esc(a.comentario)}</div>` : ''}
        ${a.ocorrencia ? `<div class="ocorr">⚠️ Ocorrência: ${esc(a.ocorrencia)}</div>` : ''}
      </li>`).join('') : '<li class="vazio">Ainda não há avaliações. Elas chegam quando o líder marca a assistência como realizada e o colportor responde no WhatsApp.</li>';
  }

  // ============================================================
  // Modo nuvem (Supabase): entrar com e-mail + senha, cadastro, espera e tempo real
  // ============================================================
  function carregarScript(src) {
    return new Promise((ok, falha) => {
      const s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = () => falha(new Error('Sem conexão para carregar o aplicativo.'));
      document.head.appendChild(s);
    });
  }
  let conectado = false;
  let ultimoAviso = null;
  async function carregarPainel() {
    // pelo servidor: Diretor e Líder/Caixa recebem tudo; o colportor, só os dados dele e o ranking
    try {
      const r = await chamar('/api/painel');
      if (!r.ok) return;
      const snap = await r.json();
      if (snap?.produtos) receberEstado(snap);
    } catch { /* tenta de novo no próximo sinal */ }
  }
  function conectarNuvem() {
    if (conectado) return;
    conectado = true;
    carregarPainel();
    sb.channel('inab-sinal')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sinal' }, (p) => {
        carregarPainel();
        const a = p.new?.aviso;
        if (a && p.new?.em !== ultimoAviso) { ultimoAviso = p.new.em; receberAviso(a); }
      })
      .subscribe((status) => {
        const ok = status === 'SUBSCRIBED';
        $('#aoVivo').classList.toggle('off', !ok);
        if (!ok) $('#aoVivoTxt').textContent = 'reconectando…';
      });
    setInterval(carregarPainel, 60000); // garantia, caso o tempo real caia
  }
  function mostrarLogin(painel = 'entrar') {
    $('#telaLogin').hidden = false;
    $('#telaAguardando').hidden = true;
    clearInterval(esperaTimer);
    painelLogin(painel);
  }
  let esperaTimer = null;
  function mostrarAguardando(texto, conferirAprovacao = true) {
    $('#telaLogin').hidden = true;
    $('#aguardandoTexto').textContent = texto;
    $('#telaAguardando').hidden = false;
    clearInterval(esperaTimer);
    if (!conferirAprovacao) return;
    esperaTimer = setInterval(async () => { // confere se o Diretor já aprovou
      await carregarEu();
      if (eu?.gestor || eu?.colportor) { clearInterval(esperaTimer); $('#telaAguardando').hidden = true; await depoisDoLogin(); toast('✅ Cadastro aprovado! Bem-vindo(a) à equipe.'); }
    }, 20000);
  }
  // Falha de rede/servidor NÃO derruba o login: tenta de novo sozinho, sem pedir a senha de novo.
  let tentativasEu = 0;
  async function depoisDoLogin() {
    $('#telaLogin').hidden = true;
    const estado = await carregarEu();
    if (estado === 'falha') {
      tentativasEu += 1;
      const espera = Math.min(30, 2 ** tentativasEu); // 2, 4, 8, 16, 30 s…
      mostrarAguardando(`Sem conexão com o servidor agora. Tentando de novo em ${espera} s… (você continua conectado)`, false);
      clearTimeout(depoisDoLogin.t);
      depoisDoLogin.t = setTimeout(depoisDoLogin, espera * 1000);
      return;
    }
    tentativasEu = 0;
    if (estado === 'sem-sessao') { await sb.auth.signOut().catch(() => {}); mostrarLogin(); return; }
    if (!eu) { mostrarLogin(); return; }
    if (eu.gestor || eu.colportor) {
      document.body.classList.remove('sem-acesso');
      $('#telaAguardando').hidden = true;
      clearInterval(esperaTimer);
      if (eu.colportor) colportorId = eu.colportor.id;
      conectarNuvem();
      if (S) render();
      return;
    }
    if (eu.cadastro?.status === 'pendente') { mostrarAguardando(`Seu cadastro como ${PERFIS[eu.cadastro.perfil] || ''} está aguardando a aprovação do Diretor. Esta tela se atualiza sozinha quando ele aprovar.`); return; }
    if (eu.cadastro?.status === 'recusado') { mostrarAguardando('Seu cadastro não foi aprovado. Fale com a liderança da equipe.'); clearInterval(esperaTimer); return; }
    // ainda não faz parte da equipe: só o cadastro
    document.body.classList.add('sem-acesso');
    mostrarAba('cadastro');
    const fc = $('#formCad');
    fc.email.value = eu.email; fc.email.readOnly = true;
    // traz os dados digitados no "Criar conta"
    const { data: ses } = await sb.auth.getSession();
    const md = ses.session?.user?.user_metadata || {};
    if (!fc.nome.value && md.nome) fc.nome.value = md.nome;
    if (!fc.apelido.value && md.apelido) fc.apelido.value = md.apelido;
    if (!fc.telefone.value && md.telefone) fc.telefone.value = md.telefone;
    if (eu.refazer) {
      const z = eu.refazer;
      fc.nome.value = z.nome || fc.nome.value; fc.apelido.value = z.apelido || fc.apelido.value;
      fc.telefone.value = z.telefone || fc.telefone.value; if (z.cidade && !fc.cidade.value) fc.cidade.value = z.cidade;
      $(`.perfil[data-perfil="${z.perfil}"]`)?.click();
      toast(`O Diretor mudou o seu perfil para ${PERFIS[z.perfil]}. Complete o cadastro: é rapidinho.`, { ms: 9000 });
      return;
    }
    if (eu.semDiretor) toast('Você é o primeiro: cadastre-se como Diretor para liberar a equipe.', { ms: 9000 });
  }
  // ---------- Modo apresentação (só na DEMONSTRAÇÃO, só o Diretor): vendas fictícias chegando sozinhas ----------
  let apresentacao = null;
  function vendaFicticia() {
    if (!S?.demo || !S.colportores?.length) return;
    const c = S.colportores[Math.floor(Math.random() * S.colportores.length)];
    const pesos = S.produtos.map((p) => (p.indisponivel ? 0 : p.grupo === 'Livros' ? 6 : p.grupo === 'Assinaturas e revistas' ? 3 : 1));
    let x = Math.random() * pesos.reduce((a, b) => a + b, 0);
    const p = S.produtos.find((_, i) => (x -= pesos[i]) <= 0) || S.produtos[0];
    const pag = ['pix', 'pix', 'pix', 'dinheiro', 'credito', 'debito'][Math.floor(Math.random() * 6)];
    const nome = p.nome.toLowerCase();
    post('/api/simular', { colportorId: c.id, texto: `vendi ${Math.random() < 0.8 ? 1 : 2}x ${nome} ${pag}`, messageId: `apres-${Date.now()}` }).catch(() => {});
  }
  function proximaVenda() { apresentacao = setTimeout(() => { vendaFicticia(); proximaVenda(); }, 20000); }
  $('#btnLimparDemo').onclick = async () => {
    if (!confirm('Apagar TODOS os dados de demonstração (colportores, líderes, vendas, escala e avaliações fictícias)?\n\nFicam: você (Diretor), os produtos, as metas de bolsa por curso e os locais.\n\nIsso não pode ser desfeito.')) return;
    try { await post('/api/limpar-demonstracao'); toast('🧹 Pronto! Dados de demonstração apagados.'); } catch (e) { toast(e.message); }
  };
  $('#btnApresentacao').onclick = () => {
    const b = $('#btnApresentacao');
    if (apresentacao) { clearTimeout(apresentacao); apresentacao = null; b.textContent = '▶ Modo apresentação'; toast('Modo apresentação pausado.'); return; }
    vendaFicticia(); proximaVenda();
    b.textContent = '⏸ Pausar apresentação';
    toast('🎬 Modo apresentação: uma venda fictícia a cada 20 s.');
  };

  async function sairDoApp() {
    if (SB && sb) { await sb.auth.signOut(); location.reload(); return; }
    await post('/api/sair');
    eu = { ...eu, gestor: null, diretor: null }; renderDiretor(); if (S) render();
  }
  $('#btnSairMenu').onclick = sairDoApp;
  $('#btnSairAguardando').onclick = sairDoApp;

  // ---------- Entrar com e-mail + senha (Supabase Auth). O app NUNCA guarda a senha: só a sessão do Supabase. ----------
  const manterConectado = () => store.get('inab-manter', '1') === '1';
  // "Manter conectado": a sessão fica no aparelho; desmarcado, só até fechar o navegador.
  const armazemSessao = {
    getItem: (k) => { try { return localStorage.getItem(k) ?? sessionStorage.getItem(k); } catch { return null; } },
    setItem: (k, v) => {
      try {
        const [usar, limpar] = manterConectado() ? [localStorage, sessionStorage] : [sessionStorage, localStorage];
        usar.setItem(k, v); limpar.removeItem(k);
      } catch { /* sem armazenamento */ }
    },
    removeItem: (k) => { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch { /* ignora */ } },
  };
  const urlDoApp = () => location.origin + location.pathname;

  function erroAuth(err) {
    const m = String(err?.message || err || '');
    if (/invalid login credentials/i.test(m)) return 'E-mail ou senha incorretos. Se você entrava com código e ainda não tem senha, toque em "Esqueci minha senha".';
    if (/email not confirmed/i.test(m)) return 'Seu e-mail ainda não foi confirmado. Abra o link que enviamos ou fale com o Diretor.';
    if (/already registered|already been registered|user_already_exists|already exists/i.test(m)) return 'Este e-mail já tem conta. Use "Entrar" ou "Esqueci minha senha".';
    if (/rate limit|too many|security purposes/i.test(m)) return 'Muitas tentativas seguidas. Aguarde um minuto e tente de novo.';
    if (/different from the old|same.*password/i.test(m)) return 'A nova senha precisa ser diferente da atual.';
    if (/password/i.test(m) && /least|short|weak|characters/i.test(m)) return 'Senha fraca: use pelo menos 8 caracteres, misturando letras e números.';
    if (/signups? not allowed|signup.*disabled/i.test(m)) return 'A criação de contas está desativada no momento. Fale com o Diretor.';
    if (/fetch|network|load failed/i.test(m)) return 'Sem conexão com o servidor. Confira a internet e tente de novo.';
    return m || 'Não foi possível concluir. Tente de novo.';
  }

  function painelLogin(nome) {
    const email = ['#formEntrar', '#formCriar', '#formEsqueci'].map((id) => $(id).email.value.trim()).find(Boolean) || '';
    $$('#telaLogin [data-painel]').forEach((el) => { el.hidden = el.dataset.painel !== nome; });
    $$('#telaLogin [data-msg]').forEach((m) => { m.textContent = ''; m.classList.remove('ok'); });
    const f = $(`#telaLogin [data-painel="${nome}"]`);
    if (f.email && !f.email.value && !f.email.hidden) f.email.value = email; // leva o e-mail de uma tela para a outra
    setTimeout(() => [...f.querySelectorAll('input')].find((i) => !i.hidden && !i.value && i.type !== 'checkbox')?.focus(), 50);
  }
  $$('[data-ir-painel]').forEach((b) => (b.onclick = () => painelLogin(b.dataset.irPainel)));
  $('#formEntrar').manter.checked = manterConectado();

  $('#formEntrar').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    ocupado(f, async () => {
      const email = f.email.value.trim().toLowerCase();
      msgForm(f, '');
      if (!emailOk(email)) { msgForm(f, 'Informe um e-mail válido.'); return; }
      if (!f.senha.value) { msgForm(f, 'Informe a sua senha.'); return; }
      store.set('inab-manter', f.manter.checked ? '1' : '0');
      try {
        const { error } = await sb.auth.signInWithPassword({ email, password: f.senha.value });
        if (error) throw error;
        salvarNoNavegador(email, f.senha.value);
        await depoisDoLogin();
        setTimeout(() => { f.senha.value = ''; }, 3000); // depois que o navegador oferecer "salvar senha"
      } catch (err) { msgForm(f, erroAuth(err)); f.senha.select(); }
    });
  };

  $('#formCriar').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    ocupado(f, async () => {
      const nome = f.nome.value.replace(/\s+/g, ' ').trim();
      const apelido = f.apelido.value.replace(/\s+/g, ' ').trim();
      const telefone = f.telefone.value.replace(/\D/g, '');
      const email = f.email.value.trim().toLowerCase();
      const erro = !/[a-zà-ú]{2,}\s+[a-zà-ú]{2,}/i.test(nome) ? 'Informe nome e sobrenome.'
        : !/^\d{10,13}$/.test(telefone) ? 'Informe o WhatsApp com DDD, ex.: (88) 99999-9999.'
          : !emailOk(email) ? 'Informe um e-mail válido.'
            : conferirNovaSenha(f.senha.value, f.confirmar.value);
      if (erro) { msgForm(f, erro); return; }
      store.set('inab-manter', '1');
      try {
        const { data, error } = await sb.auth.signUp({
          email, password: f.senha.value,
          options: { data: { nome, apelido, telefone }, emailRedirectTo: urlDoApp() },
        });
        if (error) throw error;
        if (data.session) { salvarNoNavegador(email, f.senha.value, nome); toast('✅ Conta criada! Agora complete o seu cadastro.'); await depoisDoLogin(); setTimeout(() => f.reset(), 3000); return; }
        if (data.user && !data.user.identities?.length) { msgForm(f, erroAuth('already registered')); return; }
        msgForm(f, 'Conta criada! Confirme pelo link que enviamos para o seu e-mail e depois entre com a sua senha.', true);
      } catch (err) { msgForm(f, erroAuth(err)); }
    });
  };

  $('#formEsqueci').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    ocupado(f, async () => {
      const email = f.email.value.trim().toLowerCase();
      if (!emailOk(email)) { msgForm(f, 'Informe um e-mail válido.'); return; }
      try {
        const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: urlDoApp() });
        if (error) throw error;
        msgForm(f, 'Pronto! Se este e-mail tiver conta, chega em instantes um link para criar a nova senha (confira também o spam).', true);
      } catch (err) { msgForm(f, erroAuth(err)); }
    });
  };

  $('#formNovaSenha').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    ocupado(f, async () => {
      const erro = conferirNovaSenha(f.senha.value, f.confirmar.value);
      if (erro) { msgForm(f, erro); return; }
      try {
        const { error } = await sb.auth.updateUser({ password: f.senha.value });
        if (error) throw error;
        salvarNoNavegador(f.email.value, f.senha.value);
        toast('🔑 Nova senha salva. Você já está conectado.');
        await depoisDoLogin();
        setTimeout(() => f.reset(), 3000);
      } catch (err) { msgForm(f, erroAuth(err)); }
    });
  };

  /** Volta do link do e-mail ("nova senha" ou confirmação): entra com a sessão do link e limpa o endereço. */
  async function lerRetornoDoEmail() {
    const p = new URLSearchParams(HASH_INICIAL.slice(1));
    if (!p.get('access_token') && !p.get('token_hash') && !p.get('error') && !p.get('error_code')) return null;
    history.replaceState(null, '', `${location.pathname}${location.search}#${aba}`);
    if (p.get('error') || p.get('error_code')) {
      return { erro: /expired/i.test(`${p.get('error_code')} ${p.get('error_description')}`)
        ? 'O link expirou ou já foi usado. Peça um novo abaixo.' : 'Link inválido. Peça um novo abaixo.' };
    }
    // link do e-mail que aponta direto para o app (#token_hash=…&type=recovery): o app confere o link no Supabase
    const { data, error } = p.get('token_hash')
      ? await sb.auth.verifyOtp({ token_hash: p.get('token_hash'), type: p.get('type') || 'recovery' })
      : await sb.auth.setSession({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token') || '' });
    if (error) return { erro: /expired|invalid|not found/i.test(error.message) ? 'O link expirou ou já foi usado. Peça um novo abaixo.' : erroAuth(error) };
    return { tipo: p.get('type'), email: data.session?.user?.email || '' };
  }

  // Abre direto se houver login salvo. Erro de rede ao renovar o login NÃO pede a senha de novo: tenta outra vez.
  let tentativasSessao = 0;
  async function conferirSessao() {
    const { data, error } = await sb.auth.getSession();
    const temSalvo = [localStorage, sessionStorage].some((st) => Object.keys(st).some((k) => /^sb-.*-auth-token$/.test(k)));
    if (!data.session && error && temSalvo && tentativasSessao < 8) {
      tentativasSessao += 1;
      const espera = Math.min(30, 2 ** tentativasSessao);
      mostrarAguardando(`Sem conexão agora. Tentando de novo em ${espera} s… (você continua conectado)`, false);
      setTimeout(conferirSessao, espera * 1000);
      return;
    }
    tentativasSessao = 0;
    if (!data.session) mostrarLogin(); else await depoisDoLogin();
  }

  async function iniciarNuvem() {
    try {
      await carregarScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js');
      sb = window.supabase.createClient(SB.url, SB.key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storage: armazemSessao },
      });
      const volta = await lerRetornoDoEmail();
      if (volta?.erro) { mostrarLogin('esqueci'); msgForm($('#formEsqueci'), volta.erro); }
      else if (volta?.tipo === 'recovery') { mostrarLogin('nova'); $('#formNovaSenha').email.value = volta.email; }
      else await conferirSessao();
      // se o login vencer de verdade (ex.: saiu em outro aparelho), volta para a tela de entrar
      sb.auth.onAuthStateChange((evento, sessao) => { if (evento === 'SIGNED_OUT' || (!sessao && evento !== 'INITIAL_SESSION')) mostrarLogin(); });
    } catch (err) {
      mostrarLogin();
      msgForm($('#formEntrar'), err.message);
    }
  }

  window.addEventListener('hashchange', () => {
    const h = location.hash.slice(1);
    if (ABAS.includes(h) && h !== aba) mostrarAba(h);
  });
  mostrarAba(aba);
  if (SB) iniciarNuvem();
  else { carregarEu(); conectar(); }
})();

