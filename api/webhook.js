const KV_URL = process.env.KV_REST_API_URL || process.env.STORAGE_REST_API_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.STORAGE_REST_API_TOKEN;
const RULES_KEY = 'ig_auto_reply_rules';
const HARDCODED_IG_ID = '17841473546365817';

function getCleanToken() {
  const raw = process.env.IG_ACCESS_TOKEN || '';
  return raw.trim().replace(/^["']|["']$/g, '');
}

function getApiBase(token) {
  return token.startsWith('IGAA')
    ? 'https://graph.instagram.com/v21.0'
    : 'https://graph.facebook.com/v21.0';
}

function cleanId(val) {
  if (!val) return '';
  return String(val).trim().replace(/^["']+|["']+$/g, '');
}

async function kvGet(key) {
  if (!KV_URL || !KV_TOKEN) return null;
  try {
    const res = await fetch(`${KV_URL}/get/${key}`, {
      headers: { Authorization: `Bearer ${KV_TOKEN}` }
    });
    const data = await res.json();
    return data.result ?? null;
  } catch (e) {
    console.error(`讀取 KV (${key}) 失敗:`, e);
    return null;
  }
}

async function kvSet(key, value) {
  if (!KV_URL || !KV_TOKEN) throw new Error('尚未設定 KV 資料庫環境變數');
  const payload = typeof value === 'string' ? value : JSON.stringify(value);
  const res = await fetch(`${KV_URL}/set/${key}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${KV_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  return res.ok;
}

async function getRules() {
  let raw = await kvGet(RULES_KEY);
  if (!raw) return [];
  try {
    while (typeof raw === 'string') {
      raw = JSON.parse(raw);
    }
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

async function saveRules(rules) {
  return await kvSet(RULES_KEY, JSON.stringify(rules));
}

module.exports = async function handler(req, res) {
  const action = req.query.action;

  // === 0. 一鍵啟用 IG 帳號與連結粉絲專頁的私訊 Webhook 訂閱 ===
  if (action === 'subscribe') {
    const token = getCleanToken();
    if (!token) {
      return res.status(400).json({ error: '尚未設定 IG_ACCESS_TOKEN' });
    }
    const base = getApiBase(token);
    const results = {};

    // 1) 訂閱 IG 帳號層級
    const target = token.startsWith('IGAA') ? 'me' : HARDCODED_IG_ID;
    const igSubRes = await fetch(
      `${base}/${target}/subscribed_apps?subscribed_fields=comments,messages&access_token=${encodeURIComponent(token)}`,
      { method: 'POST' }
    );
    results.igAccount = await igSubRes.json();

    // 2) 若為 EAA 權杖，同時查詢連結的 Facebook 粉絲專頁並訂閱私訊事件
    if (!token.startsWith('IGAA')) {
      const meRes = await fetch(
        `https://graph.facebook.com/v21.0/me?fields=id,name,access_token&access_token=${encodeURIComponent(token)}`
      );
      const meData = await meRes.json();
      results.connectedObject = { id: meData.id, name: meData.name };

      if (meData.id) {
        const pageToken = meData.access_token || token;
        const pageSubRes = await fetch(
          `https://graph.facebook.com/v21.0/${meData.id}/subscribed_apps?subscribed_fields=messages,messaging_postbacks,feed&access_token=${encodeURIComponent(pageToken)}`,
          { method: 'POST' }
        );
        results.pageSubscription = await pageSubRes.json();
      }
    }

    return res.status(200).json({
      tokenType: token.startsWith('IGAA') ? 'IGAA (Instagram Login)' : 'EAA (Facebook Login)',
      results
    });
  }

  // === 1. 管理後台 API ===
  if (action === 'rules' || action === 'posts') {
    const adminPwd = process.env.ADMIN_PASSWORD;
    const providedPwd = req.headers['x-admin-password'];

    if (!adminPwd || providedPwd !== adminPwd) {
      return res.status(401).json({ error: '管理密碼錯誤或尚未在 Vercel 設定 ADMIN_PASSWORD' });
    }

    if (action === 'rules') {
      if (req.method === 'GET') {
        const rules = await getRules();
        return res.status(200).json({ rules });
      }
      if (req.method === 'POST') {
        const { rules } = req.body;
        if (!Array.isArray(rules)) {
          return res.status(400).json({ error: '資料格式錯誤' });
        }
        await saveRules(rules);
        return res.status(200).json({ success: true });
      }
    }

    if (action === 'posts' && req.method === 'GET') {
      const token = getCleanToken();
      if (!token) {
        return res.status(400).json({ error: '尚未在 Vercel 環境變數設定 IG_ACCESS_TOKEN' });
      }

      try {
        const base = getApiBase(token);
        const target = token.startsWith('IGAA') ? 'me' : HARDCODED_IG_ID;
        const mediaRes = await fetch(
          `${base}/${target}/media?fields=id,caption,media_type,permalink,timestamp&limit=20&access_token=${encodeURIComponent(token)}`
        );
        const mediaData = await mediaRes.json();
        if (!mediaRes.ok) {
          return res.status(400).json({ error: mediaData.error?.message || '無法讀取貼文清單' });
        }
        return res.status(200).json({ posts: mediaData.data || [] });
      } catch (err) {
        return res.status(500).json({ error: '讀取 IG 貼文發生錯誤' });
      }
    }
  }

  // === 2. Meta Webhook 網址驗證 (GET) ===
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === process.env.VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send('驗證失敗：Token 不符');
  }

  // === 3. 接收 IG 留言與私訊確認互動 (POST) ===
  if (req.method === 'POST') {
    try {
      const body = req.body || {};
      console.log('WEBHOOK_RAW:', JSON.stringify(body));

      if (body.object === 'instagram') {
        const allRules = await getRules();
        const activeRules = allRules.filter(r => r && r.enabled !== false);

        for (const entry of body.entry || []) {
          const igAccountId = cleanId(entry.id) || HARDCODED_IG_ID;

          // 【情境 A】貼文下方新留言
          for (const change of entry.changes || []) {
            if (change.field === 'comments' && change.value) {
              const commentId = change.value.id;
              const commentText = (change.value.text || '').toLowerCase();
              const incomingMediaId = change.value.media?.id || '';

              if (change.value.from && cleanId(change.value.from.id) === igAccountId) {
                continue;
              }

              const matchedRule = activeRules.find(rule => {
                const mediaMatch = !rule.mediaId || rule.mediaId === incomingMediaId;
                const keywordMatch = (rule.keywords || []).some(kw =>
                  kw.trim() && commentText.includes(kw.trim().toLowerCase())
                );
                return mediaMatch && keywordMatch;
              });

              if (matchedRule && commentId) {
                const publicList = (matchedRule.publicReplies || []).filter(t => t.trim());
                if (publicList.length > 0) {
                  const randomReply = publicList[Math.floor(Math.random() * publicList.length)];
                  await replyToPublicComment(commentId, randomReply);
                }

                if (matchedRule.askConfirmText) {
                  await sendConfirmPrivateReply(
                    igAccountId,
                    commentId,
                    matchedRule.askConfirmText,
                    `CONFIRM_${matchedRule.id}`
                  );
                }
              }
            }

            if (change.field === 'messages' && change.value) {
              const val = change.value;
              const senderId = cleanId(val.sender?.id);
              if (senderId && senderId !== igAccountId) {
                const payload = val.message?.quick_reply?.payload || val.postback?.payload || '';
                const msgText = (val.message?.text || val.postback?.title || '').trim();
                await handleSecondStageReply(igAccountId, senderId, payload, msgText, activeRules);
              }
            }
          }

          // 【情境 B】標準 entry.messaging 格式
          for (const messagingEvent of entry.messaging || []) {
            if (messagingEvent.message?.is_echo) continue;
            const senderId = cleanId(messagingEvent.sender?.id);
            if (!senderId || senderId === igAccountId) continue;

            const payload =
              messagingEvent.message?.quick_reply?.payload ||
              messagingEvent.postback?.payload ||
              '';
            const msgText = (
              messagingEvent.message?.text ||
              messagingEvent.postback?.title ||
              ''
            ).trim();

            if (payload || msgText) {
              await handleSecondStageReply(igAccountId, senderId, payload, msgText, activeRules);
            }
          }
        }
      }

      return res.status(200).send('EVENT_RECEIVED');
    } catch (error) {
      console.error('處理 Webhook 發生錯誤:', error);
      return res.status(500).send('Internal Server Error');
    }
  }

  return res.status(405).send('Method Not Allowed');
};

async function handleSecondStageReply(igAccountId, senderId, payload, msgText, activeRules) {
  console.log('處理私訊互動 -> senderId:', senderId, 'payload:', payload, 'text:', msgText);
  let confirmedRule = null;

  if (payload.startsWith('CONFIRM_')) {
    const ruleId = payload.replace('CONFIRM_', '');
    confirmedRule = activeRules.find(r => String(r.id) === String(ruleId));
  }
  if (!confirmedRule && ['我已完成', '已完成', '領取連結', '已追蹤', '追蹤了'].some(kw => msgText.includes(kw))) {
    confirmedRule = activeRules[0];
  }

  if (confirmedRule && confirmedRule.finalLinkReply) {
    await sendFinalLinkMessage(igAccountId, senderId, confirmedRule.finalLinkReply);
  } else {
    console.log('未匹配第二段規則，目前啟用規則數:', activeRules.length);
  }
}

async function replyToPublicComment(commentId, replyText) {
  const token = getCleanToken();
  const base = getApiBase(token);
  const url = `${base}/${commentId}/replies`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ message: replyText })
  });
  const data = await response.json();
  if (!response.ok) console.error('公開留言回覆失敗:', data);
}

async function sendConfirmPrivateReply(igAccountId, commentId, text, payload) {
  const token = getCleanToken();
  const base = getApiBase(token);
  const target = token.startsWith('IGAA') ? 'me' : igAccountId;
  const url = `${base}/${target}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      recipient: { comment_id: commentId },
      message: {
        text: text,
        quick_replies: [
          {
            content_type: 'text',
            title: '✅ 我已完成，領取連結',
            payload: payload
          }
        ]
      }
    })
  });
  const data = await response.json();
  if (!response.ok) console.error('第一階段私訊發送失敗:', data);
}

async function sendFinalLinkMessage(igAccountId, recipientUserId, finalText) {
  const token = getCleanToken();
  const base = getApiBase(token);
  const target = token.startsWith('IGAA') ? 'me' : igAccountId;
  const url = `${base}/${target}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      recipient: { id: recipientUserId },
      message: { text: finalText }
    })
  });
  const data = await response.json();
  if (!response.ok) {
    console.error('最終連結私訊發送失敗:', JSON.stringify(data));
  } else {
    console.log('最終連結私訊發送成功:', JSON.stringify(data));
  }
}
// === END ===
