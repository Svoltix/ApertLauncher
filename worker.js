const GITHUB_OWNER = "Svoltix";
const GITHUB_REPO = "ApertLauncher";
const GITHUB_FILE = "servers.json";
const CLOUDTIPS_URL = "https://pay.cloudtips.ru/p/e98271ea";

const PRICES = {
  basic_7:  { label: "Базовый — 7 дней",  days: 7,  price: 150, vip: false },
  basic_30: { label: "Базовый — 30 дней", days: 30, price: 500, vip: false },
  vip_7:    { label: "👑 VIP-Топ — 7 дней",  days: 7,  price: 300, vip: true },
  vip_30:   { label: "👑 VIP-Топ — 30 дней", days: 30, price: 900, vip: true }
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. Страница заказа рекламы
    if (url.pathname === "/order") {
      if (request.method === "GET") {
        return new Response(renderOrderPage(), {
          headers: { "Content-Type": "text/html; charset=utf-8" }
        });
      }
      if (request.method === "POST") {
        return await handleOrderSubmit(request, env);
      }
    }

    // 2. Вебхук от Telegram-бота
    if (url.pathname === "/tg-webhook" && request.method === "POST") {
      return await handleTelegramWebhook(request, env);
    }
if (url.pathname === "/setup") {
  const hook = url.origin + "/tg-webhook";
  const tgApi = "https://api." + "telegram.org/bot";
  const r = await fetch(tgApi + env.TG_BOT_TOKEN + "/setWebhook?url=" + encodeURIComponent(hook));
  return new Response(await r.text(), { headers: { "Content-Type": "application/json" } });
}

    // 3. Авторизация Ely.by для лаунчера
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type"
        }
      });
    }

    if (request.method === "POST") {
      const body = await request.json();
      const params = new URLSearchParams();
      params.append("client_id", body.client_id || env.ELY_CLIENT_ID || "apert-launcher1");
      params.append("client_secret", env.ELY_SECRET);
      params.append("grant_type", body.grant_type || "authorization_code");
      if (body.code) params.append("code", body.code);
      if (body.redirect_uri || env.ELY_REDIRECT_URI) {
        params.append("redirect_uri", body.redirect_uri || env.ELY_REDIRECT_URI);
      }
      if (body.refresh_token) params.append("refresh_token", body.refresh_token);

      const elyRes = await fetch("https://account.ely.by/api/oauth2/v1/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString()
      });
      const text = await elyRes.text();
      return new Response(text, {
        status: elyRes.status,
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
      });
    }

    return new Response("Apert Launcher API is running.", { status: 200 });
  }
};
async function handleOrderSubmit(request, env) {
  const form = await request.formData();
  const name = (form.get("name") || "").toString().trim().slice(0, 40);
  const ip = (form.get("ip") || "").toString().trim().slice(0, 60);
  const version = (form.get("version") || "").toString().trim().slice(0, 30);
  const desc = (form.get("desc") || "").toString().trim().slice(0, 90);
  const contact = (form.get("contact") || "").toString().trim().slice(0, 50);
  const planKey = (form.get("plan") || "basic_7").toString();
  const plan = PRICES[planKey] || PRICES.basic_7;

  if (!name || !ip || !version) {
    return new Response("Заполните название, IP и версию сервера!", { status: 400 });
  }

  const orderId = "AD-" + Math.floor(1000 + Math.random() * 9000);
  const orderData = {
    id: orderId, name, ip, version, desc, contact,
    days: plan.days, price: plan.price, vip: plan.vip, planLabel: plan.label
  };

  await env.ADS_KV.put(orderId, JSON.stringify(orderData), { expirationTtl: 259200 });

  const tgText =
    `🆕 <b>Новая заявка #${orderId}</b>\n\n` +
    `🏷 <b>Сервер:</b> ${escapeHtml(name)}\n` +
    `🌐 <b>IP:</b> <code>${escapeHtml(ip)}</code>\n` +
    `🎮 <b>Версия:</b> ${escapeHtml(version)}\n` +
    `📝 <b>Описание:</b> ${escapeHtml(desc || "—")}\n` +
    `📦 <b>Тариф:</b> ${plan.label} (<b>${plan.price} ₽</b>)\n` +
    `👤 <b>Контакт:</b> ${escapeHtml(contact || "не указан")}\n\n` +
    `<i>Проверь поступление ${plan.price} ₽ с кодом #${orderId} в Т-Банке:</i>`;

  await fetch("https://api.telegram.org/bot" + env.TG_BOT_TOKEN + "/sendMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: env.TG_ADMIN_ID,
      text: tgText,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
          { text: "✅ Одобрить и опубликовать", callback_data: `approve:${orderId}` },
          { text: "❌ Отклонить", callback_data: `reject:${orderId}` }
        ]]
      }
    })
  });

  return new Response(renderPayRedirectPage(orderData), {
    headers: { "Content-Type": "text/html; charset=utf-8" }
  });
}

async function handleTelegramWebhook(request, env) {
  const update = await request.json();
  if (update.callback_query) {
    const cb = update.callback_query;
    if (cb.from.id.toString() !== env.TG_ADMIN_ID.toString()) {
      return new Response("Forbidden", { status: 403 });
    }
    const [action, orderId] = (cb.data || "").split(":");
    const raw = await env.ADS_KV.get(orderId);
    if (!raw) {
      await answerCallback(env, cb.id, "Заявка уже обработана или устарела.");
      return new Response("OK");
    }
    const order = JSON.parse(raw);
    if (action === "approve") {
      await publishServerToGitHub(env, order);
      await env.ADS_KV.delete(orderId);
      await editTgMessage(env, cb.message.chat.id, cb.message.message_id,
        cb.message.text + `\n\n✅ <b>ОДОБРЕНО И ДОБАВЛЕНО В ЛАУНЧЕР!</b>`);
      await answerCallback(env, cb.id, "Сервер опубликован на GitHub!");
    } else if (action === "reject") {
      await env.ADS_KV.delete(orderId);
      await editTgMessage(env, cb.message.chat.id, cb.message.message_id,
        cb.message.text + `\n\n❌ <b>ОТКЛОНЕНО</b>`);
      await answerCallback(env, cb.id, "Заявка отклонена.");
    }
  }
  return new Response("OK");
}

async function publishServerToGitHub(env, order) {
  const apiUrl = "https://api.github.com/repos/" + GITHUB_OWNER + "/" + GITHUB_REPO + "/contents/" + GITHUB_FILE;
  const headers = {
    "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
    "User-Agent": "ApertLauncher-Worker",
    "Accept": "application/vnd.github+json"
  };

  const getRes = await fetch(apiUrl, { headers });
  const fileData = await getRes.json();
  const currentContent = decodeURIComponent(escape(atob(fileData.content.replace(/\n/g, ""))));
  let servers = JSON.parse(currentContent || "[]");

  const now = new Date();
  servers = servers.filter(s => !s.ExpiresAt || new Date(s.ExpiresAt) > now);

  const expires = new Date(now.getTime() + order.days * 24 * 60 * 60 * 1000).toISOString();
  servers.push({
    Name: order.name,
    Description: order.desc,
    Ip: order.ip,
    Version: order.version,
    IsPromoted: order.vip,
    ExpiresAt: expires
  });

  const updatedJson = JSON.stringify(servers, null, 2);
  const encodedBase64 = btoa(unescape(encodeURIComponent(updatedJson)));

  await fetch(apiUrl, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      message: `Add server ${order.name} (#${order.id})`,
      content: encodedBase64,
      sha: fileData.sha
    })
  });
}

async function answerCallback(env, callbackId, text) {
  await fetch("https://api.telegram.org/bot" + env.TG_BOT_TOKEN + "/answerCallbackQuery", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackId, text })
  });
}

async function editTgMessage(env, chatId, messageId, newText) {
  await fetch("https://api.telegram.org/bot" + env.TG_BOT_TOKEN + "/editMessageText", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, message_id: messageId, text: newText, parse_mode: "HTML" })
  });
}

function escapeHtml(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function renderOrderPage() {
  return [
    '<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Размещение сервера — Apert Launcher</title><style>',
    'body{margin:0;font-family:"Segoe UI",sans-serif;background:#0b0f17;color:#fff;display:flex;justify-content:center;align-items:center;min-height:100vh;padding:16px}',
    '.card{background:#131926;border:1px solid rgba(255,255,255,.14);border-radius:20px;padding:26px;max-width:420px;width:100%;box-shadow:0 20px 50px rgba(0,0,0,.6)}',
    'h2{margin:0 0 6px;font-size:20px}p.sub{margin:0 0 18px;color:#94a3b8;font-size:13px}',
    'label{display:block;font-size:12px;color:#cbd5e1;margin:10px 0 4px}',
    'input,select{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:#0d121c;color:#fff;font-size:14px;outline:none}',
    'input:focus,select:focus{border-color:#38bdf8}',
    'button{width:100%;margin-top:18px;padding:12px;border:none;border-radius:12px;background:linear-gradient(135deg,#00c6ff,#0072ff);color:#fff;font-weight:bold;font-size:14px;cursor:pointer}',
    '</style></head><body><form class="card" method="POST" action="/order">',
    '<h2>📢 Размещение в Apert Launcher</h2>',
    '<p class="sub">Заполните данные сервера, оплатите тариф через CloudTips — после быстрой модерации сервер появится в лаунчере.</p>',
    '<label>Название сервера *</label><input name="name" required maxlength="40" placeholder="Например: ApertCraft">',
    '<label>IP-адрес сервера *</label><input name="ip" required maxlength="60" placeholder="play.example.ru">',
    '<label>Версия игры *</label><input name="version" required maxlength="30" placeholder="1.20.1 Fabric">',
    '<label>Короткое описание (до 90 символов)</label><input name="desc" maxlength="90" placeholder="Выживание без вайпов">',
    '<label>Ваш Telegram для связи</label><input name="contact" maxlength="50" placeholder="@username">',
    '<label>Тариф размещения</label><select name="plan">',
    `<option value="basic_7">${PRICES.basic_7.label} — ${PRICES.basic_7.price} ₽</option>`,
    `<option value="basic_30">${PRICES.basic_30.label} — ${PRICES.basic_30.price} ₽</option>`,
    `<option value="vip_7">${PRICES.vip_7.label} — ${PRICES.vip_7.price} ₽</option>`,
    `<option value="vip_30">${PRICES.vip_30.label} — ${PRICES.vip_30.price} ₽</option>`,
    '</select><button type="submit">Перейти к оплате →</button></form></body></html>'
  ].join('');
}

function renderPayRedirectPage(order) {
  return [
    '<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>Оплата заявки #${order.id}</title><style>`,
    'body{margin:0;font-family:"Segoe UI",sans-serif;background:#0b0f17;color:#fff;display:flex;justify-content:center;align-items:center;min-height:100vh;padding:16px}',
    '.card{background:#131926;border:1px solid #ffd54f66;border-radius:20px;padding:26px;max-width:420px;width:100%;text-align:center}',
    '.code{display:inline-block;background:#ffb30022;border:1px solid #ffd54f;color:#ffd54f;font-family:monospace;font-size:20px;font-weight:bold;padding:8px 16px;border-radius:10px;margin:12px 0}',
    'p{color:#cbd5e1;font-size:13.5px;line-height:1.5}',
    'a.btn{display:block;margin-top:18px;padding:13px;border-radius:12px;background:linear-gradient(135deg,#ffb300,#ff8f00);color:#0b0f17;font-weight:bold;text-decoration:none;font-size:14.5px}',
    `</style></head><body><div class="card"><h2>Заявка #${order.id} создана!</h2>`,
    `<p>Переведите <b>${order.price} ₽</b> по ссылке ниже и <b>обязательно укажите код заявки в комментарии к донату</b>:</p>`,
    `<div class="code">#${order.id}</div>`,
    `<p style="font-size:12px;color:#94a3b8;">После проверки платежа сервер «${escapeHtml(order.name)}» появится в лаунчере.</p>`,
    `<a class="btn" href="${CLOUDTIPS_URL}" target="_blank">💳 Оплатить ${order.price} ₽ в CloudTips</a></div></body></html>`
  ].join('');
}
