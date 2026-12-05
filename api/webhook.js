// 1. 【關鍵字與私訊對照表】未來新增活動只要在這裡加一行即可！
const KEYWORD_RULES = [
  {
    keywords: ['test路線'],
    reply: '哈囉！這是你索取的專屬旅遊路線與地圖整理 👉 https://你的連結1'
  },
  {
    keywords: ['test優惠', 'test折扣', 'test團購'],
    reply: '感謝支持！專屬粉絲限時優惠碼是【EMILY2026】，結帳連結在這裡 👉 https://你的連結2'
  },
  {
    keywords: ['test+1', 'test連結'],
    reply: '收到你的 +1 囉！你要的資訊傳給你了 👉 https://你的連結3'
  }
];

export default async function handler(req, res) {
  // === GET 請求：處理 Meta Webhook 網址驗證 ===
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === process.env.VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send('驗證失敗：Token 不符');
  }

  // === POST 請求：接收 IG 留言並比對關鍵字 ===
  if (req.method === 'POST') {
    try {
      const body = req.body;

      if (body.object === 'instagram') {
        for (const entry of body.entry || []) {
          const igAccountId = entry.id; // 自動取得你的 IG 商業帳號 ID

          for (const change of entry.changes || []) {
            if (change.field === 'comments' && change.value) {
              const commentId = change.value.id;
              const commentText = (change.value.text || '').toLowerCase();

              // 避免機器人回覆自己的留言造成無限迴圈
              if (change.value.from && change.value.from.id === igAccountId) {
                continue;
              }

              // 比對留言內容是否符合 KEYWORD_RULES
              const matchedRule = KEYWORD_RULES.find(rule =>
                rule.keywords.some(kw => commentText.includes(kw.toLowerCase()))
              );

              // 發送私人回覆（帶入 igAccountId）
              if (matchedRule && commentId) {
                await sendPrivateReply(igAccountId, commentId, matchedRule.reply);
              }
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
}

// === 呼叫 Graph API 發送留言私人回覆 ===
async function sendPrivateReply(igAccountId, commentId, messageText) {
  // 針對 EAA 權杖使用 graph.facebook.com 搭配實際 IG 商業帳號 ID
  const url = `https://graph.facebook.com/v21.0/${igAccountId}/messages`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.IG_ACCESS_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      recipient: { comment_id: commentId },
      message: { text: messageText }
    })
  });

  const data = await response.json();
  if (!response.ok) {
    console.error('IG 私訊發送失敗:', data);
  } else {
    console.log('IG 私訊發送成功:', data);
  }
}
