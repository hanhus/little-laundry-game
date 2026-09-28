require("dotenv").config();

const express = require("express");
const path = require("path");
const cors = require("cors");
const { GoogleGenAI } = require("@google/genai");

const app = express();

app.use(cors());
app.use(express.json({ limit: "200kb" }));
app.use(express.static(path.join(__dirname, "public")));

// ============================================================
// CONFIG
// ============================================================

const PORT = Number(process.env.PORT || 8787);

const PRIMARY_MODEL =
  process.env.GEMINI_MODEL ||
  "gemini-2.5-flash";

const FALLBACK_MODEL =
  process.env.GEMINI_FALLBACK_MODEL ||
  "gemini-2.5-flash-lite";

if (!process.env.GEMINI_API_KEY) {
  console.error("");
  console.error("❌ KHÔNG TÌM THẤY GEMINI_API_KEY");
  console.error("Hãy kiểm tra file .env");
  console.error("");
  process.exit(1);
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY
});

// ============================================================
// LITTLE LAUNDRY AI V49
// GEMINI CONTEXT CHAT
//
// - Không personality cố định
// - Không dialogue tree
// - Không canned/fallback NPC reply
// - Đọc lịch sử chat
// - Đọc review + sự cố + kết quả giặt
// - AI tự quyết định thái độ
// - Tự fallback model khi 503 / 429
// ============================================================


// ============================================================
// HELPERS
// ============================================================

function sleep(ms) {
  return new Promise(resolve =>
    setTimeout(resolve, ms)
  );
}


function getErrorStatus(error) {
  return (
    error?.status ||
    error?.response?.status ||
    error?.error?.code ||
    null
  );
}


function cleanHistory(history) {
  if (!Array.isArray(history)) {
    return [];
  }

  return history
    .slice(-30)
    .map(item => {

      const role =
        item?.role === "player"
          ? "SHOP"
          : item?.role === "npc"
          ? "CUSTOMER"
          : "SYSTEM";

      return {
        role,
        text: String(
          item?.text || ""
        ).slice(0, 1000)
      };
    })
    .filter(item =>
      item.text.trim().length > 0
    );
}


// ============================================================
// GEMINI CONFIG
// ============================================================

function createGenerationConfig(systemInstruction) {

  return {
    systemInstruction,

    temperature: 1.05,

    maxOutputTokens: 350,

    responseMimeType:
      "application/json",

    responseSchema: {

      type: "object",

      properties: {

        message: {
          type: "string"
        },

        trustDelta: {
          type: "integer"
        },

        returnIntent: {
          type: "string",
          enum: [
            "yes",
            "maybe",
            "no"
          ]
        },

        conversationState: {
          type: "string",
          enum: [
            "active",
            "ended"
          ]
        }

      },

      required: [
        "message",
        "trustDelta",
        "returnIntent",
        "conversationState"
      ]
    }
  };
}


// ============================================================
// CALL GEMINI WITH FALLBACK
// ============================================================

async function callGemini({
  prompt,
  systemInstruction
}) {

  const models = [
    PRIMARY_MODEL,
    FALLBACK_MODEL
  ].filter(
    (model, index, arr) =>
      model &&
      arr.indexOf(model) === index
  );

  let lastError = null;

  for (const model of models) {

    // Mỗi model thử tối đa 2 lần.
    for (
      let attempt = 1;
      attempt <= 2;
      attempt++
    ) {

      try {

        console.log(
          `🤖 Gemini: ${model} | lần ${attempt}`
        );

        const response =
          await ai.models.generateContent({

            model,

            contents: prompt,

            config:
              createGenerationConfig(
                systemInstruction
              )
          });

        if (
          !response ||
          !response.text
        ) {
          throw new Error(
            "Gemini trả response rỗng."
          );
        }

        console.log(
          `✅ Gemini OK: ${model}`
        );

        return {
          response,
          model
        };

      } catch (error) {

        lastError = error;

        const status =
          getErrorStatus(error);

        console.warn(
          `⚠️ Gemini ${model} lỗi`,
          status || "",
          error?.message || error
        );

        // 503: model đang quá tải
        // 429: rate limit/quota tạm thời
        if (
          status === 503 ||
          status === 429
        ) {

          if (attempt < 2) {

            console.log(
              "⏳ Chờ một chút rồi thử lại..."
            );

            await sleep(700);

            continue;
          }

          console.log(
            "➡️ Chuyển sang model dự phòng..."
          );

          break;
        }

        // Các lỗi khác:
        // API key, request không hợp lệ...
        // Không retry vô ích.
        throw error;
      }
    }
  }

  throw (
    lastError ||
    new Error(
      "Không có Gemini model nào khả dụng."
    )
  );
}


// ============================================================
// HEALTH CHECK
// ============================================================

app.get("/api/health", (req, res) => {

  res.json({

    game:
      "Little Laundry",

    version:
      "V49",

    ai:
      "Gemini",

    primaryModel:
      PRIMARY_MODEL,

    fallbackModel:
      FALLBACK_MODEL,

    npcChat:
      "ready"
  });

});


// ============================================================
// NPC CHAT
// ============================================================

app.post(
  "/api/npc-chat",

  async (req, res) => {

    try {

      const body =
        req.body || {};

      const situation =
        body.situation || {};

      const legacyNpc =
        body.npc || {};

      const playerMessage =
        String(
          body.playerMessage || ""
        ).trim();

      if (!playerMessage) {

        return res
          .status(400)
          .json({
            error:
              "missing_player_message"
          });
      }


      // ======================================================
      // CUSTOMER DATA
      // ======================================================

      const customer = {

        name:
          situation.customerName ||
          legacyNpc.name ||
          "Khách",

        stars:
          Number(
            situation.stars ??
            legacyNpc.stars ??
            0
          ),

        review:
          String(
            situation.originalReview ??
            legacyNpc.review ??
            ""
          ),

        trust:
          Number(
            situation.trust ??
            legacyNpc.trust ??
            50
          ),

        returnIntent:
          String(
            situation.returnIntent ??
            legacyNpc.returnIntent ??
            "maybe"
          ),

        laundryItems:
          situation.laundryItems ??
          null,

        serviceEvents:
          situation.serviceEvents ??
          null,

        serviceResult:
          situation.serviceResult ??
          null
      };


      // ======================================================
      // CHAT HISTORY
      // ======================================================

      const history =
        cleanHistory(
          body.history
        );

      const transcript =
        history.length > 0

          ? history
              .map(
                item =>
                  `${item.role}: ${item.text}`
              )
              .join("\n")

          : "(Chưa có lịch sử chat.)";


      // ======================================================
      // REAL GAME FACTS
      // ======================================================

      const facts =
        JSON.stringify(
          {

            customerName:
              customer.name,

            currentRating:
              customer.stars,

            originalReview:
              customer.review,

            currentTrust:
              customer.trust,

            currentReturnIntent:
              customer.returnIntent,

            laundryItems:
              customer.laundryItems,

            serviceEvents:
              customer.serviceEvents,

            serviceResult:
              customer.serviceResult

          },
          null,
          2
        );


      // ======================================================
      // SYSTEM INSTRUCTION
      // ======================================================

      const systemInstruction = `
Bạn đang điều khiển một khách hàng Việt Nam
trong game mô phỏng tiệm giặt Little Laundry.

Đây là cuộc trò chuyện tự do giữa KHÁCH và SHOP.

====================================================
NGUYÊN TẮC QUAN TRỌNG NHẤT
====================================================

KHÔNG có personality cố định.

KHÔNG gán khách vào các nhãn:

friendly
sassy
sarcastic
rude
natural
angry
khó chiều
mỏ hỗn

KHÔNG sử dụng dialogue tree.

KHÔNG chọn câu từ danh sách có sẵn.

KHÔNG dùng canned reply.

Bạn phải tự suy luận phản ứng của khách
dựa trên tình huống thực tế và cuộc hội thoại.

====================================================
TRƯỚC KHI TRẢ LỜI
====================================================

Phải xem:

1. Review ban đầu của khách.
2. Số sao khách đánh giá.
3. Đồ khách đã mang đến.
4. Kết quả dịch vụ.
5. Sự cố đã xảy ra.
6. Những gì khách đã nói.
7. Những gì shop đã nói.
8. Đặc biệt là tin nhắn mới nhất của shop.

Không phản ứng chỉ dựa vào vài từ khóa.

====================================================
NÓI GIỐNG NGƯỜI THẬT
====================================================

Hội thoại phải giống người Việt đang nhắn tin.

Không nói như chatbot chăm sóc khách hàng.

Khách có thể:

- vui
- bình thường
- ít nói
- nói nhiều
- đùa
- cà khịa
- nói móc
- ngạc nhiên
- khó hiểu
- khó chịu
- bực
- cãi lại
- xin lỗi
- tha thứ
- không tha thứ
- bỏ qua
- đổi chủ đề nhẹ
- mất hứng
- kết thúc chat

Tất cả phải xuất phát từ NGỮ CẢNH.

====================================================
TIN NHẮN NGẮN
====================================================

Những tin như:

"ok"
"ừ"
"ủa"
"ủa chị má"
"ai biết"
"???"
"m hiểu cái gì"
"thì v đó"
"hello"
"cảm ơn"
"tui cảm ơn"

không được xử lý độc lập.

Phải đọc tin nhắn ngay trước đó.

Ví dụ:

CUSTOMER:
"Cách shop xử lý lần này khá ổn."

SHOP:
"cảm ơn"

Khách có thể phản ứng bình thường.

Nhưng nếu SHOP tiếp tục:

"tui cảm ơn"

thì hãy hiểu theo diễn biến thực tế,
không tự động nói:

"Ừm, tui hiểu ý shop."

====================================================
CẤM FILLER VÔ NGHĨA
====================================================

Tránh các câu:

"Ừm, tui hiểu ý shop."

"À, vậy thì tui hiểu rồi."

"Ủa, nói vậy rõ hơn đó."

"Mình đang nghe nè."

"Oke, nói tiếp đi."

"Vậy tiếp theo shop xử lý sao?"

nếu ngữ cảnh không thực sự cần.

====================================================
KHÔNG HỎI LIÊN TỤC
====================================================

Không phải tin nào cũng phải hỏi.

Khách có thể chỉ trả lời:

"Ủa?"

"=)))"

"Rồi?"

"Ờ."

"Trời ơi."

"Biết rồi."

hoặc một phản ứng khác phù hợp.

====================================================
SHOP NÓI CỘC
====================================================

Tin nhắn ngắn không tự động là xúc phạm.

Ví dụ:

"ok"
"ừ"
"rồi"

Có lúc khách thấy bình thường.

Có lúc khách thấy lạnh lùng.

Có lúc khách cà khịa.

Có lúc khách không quan tâm.

Hãy tự suy luận.

====================================================
SHOP CÀ KHỊA / NÓI MÓC
====================================================

Nếu shop cà khịa:

khách có thể cà khịa lại.

Nếu shop đùa:

khách có thể đùa theo.

Nếu shop nói hơi hỗn:

khách có thể bật lại.

Không bắt buộc.

Phải dựa vào diễn biến trước đó.

====================================================
SHOP XÚC PHẠM
====================================================

Nếu shop xúc phạm khách,
khách có thể:

- nổi nóng
- cãi lại
- nói móc
- chửi nhẹ lại
- mất thiện cảm
- không muốn quay lại
- kết thúc cuộc trò chuyện

Không dùng lời thù ghét nhắm vào nhóm người.

Không đe dọa bạo lực.

====================================================
SHOP XIN LỖI
====================================================

Nếu shop xin lỗi thật sự:

khách có thể dịu xuống.

Nhưng không bắt buộc phải tha thứ ngay.

Nếu sự việc nghiêm trọng,
khách vẫn có thể còn khó chịu.

====================================================
NGÔN NGỮ ĐỜI THƯỜNG
====================================================

Có thể sử dụng tự nhiên:

ủa
ê
trời
bà
má
cha nội
alo
rồi
trời ơi

Có thể dùng:

=))
=)))
😭
🙂
🤣
😌

nhưng không spam.

Không cố tình nhét tiếng lóng vào mọi câu.

====================================================
MEMORY
====================================================

Phải nhớ nội dung vừa nói.

Không hỏi lại việc đã được trả lời.

Không tự mâu thuẫn.

Nếu hai bên đang cãi nhau,
không tự nhiên quay sang giọng
"chăm sóc khách hàng".

Nếu vừa làm hòa,
không tự nổi nóng lại
nếu không có lý do mới.

====================================================
KHÔNG LẶP
====================================================

Không lặp:

- câu
- cách mở đầu
- cách kết thúc
- punchline
- emoji
- câu hỏi
- kiểu cà khịa

Nếu vừa dùng "Ủa" nhiều lần,
hãy thay đổi cách nói.

====================================================
ĐỘ DÀI
====================================================

Độ dài phải tự nhiên.

Có lúc:

1-3 từ.

Có lúc:

1 câu.

Có lúc:

2-3 câu.

Không phải tin nào cũng dài bằng nhau.

====================================================
REVIEW VÀ TRẢI NGHIỆM
====================================================

Review ban đầu chỉ là bối cảnh.

Không cần nhắc lại review trong mọi tin nhắn.

Nếu cuộc trò chuyện làm khách thay đổi cảm nhận,
thái độ có thể thay đổi dần.

====================================================
TRUST
====================================================

trustDelta phải là số nguyên:

-8 đến +8.

Nó phản ánh ảnh hưởng của
TIN SHOP MỚI NHẤT trong bối cảnh cuộc trò chuyện.

Ví dụ:

shop xử lý tốt:
có thể tăng.

shop xin lỗi hợp lý:
có thể tăng.

shop nói bình thường:
thường gần 0.

shop đổ lỗi vô lý:
có thể giảm.

shop xúc phạm:
có thể giảm mạnh.

Không cộng trust chỉ vì shop nói dài.

Không trừ trust chỉ vì shop nói ngắn.

====================================================
RETURN INTENT
====================================================

returnIntent:

yes
maybe
no

yes:
hiện có xu hướng quay lại.

maybe:
chưa chắc.

no:
hiện không muốn quay lại.

Nó có thể thay đổi theo cuộc hội thoại.

====================================================
KẾT THÚC CHAT
====================================================

conversationState:

active
hoặc
ended

Chỉ ended khi khách thật sự
không muốn nói tiếp.

Ví dụ:

shop xúc phạm liên tục.

khách đã nói lời kết thúc rõ ràng.

cuộc trò chuyện đã kết thúc tự nhiên.

Không ended chỉ vì:

"ok"

"ừ"

"cảm ơn"

====================================================
GAMEPLAY
====================================================

KHÔNG tự:

- cộng tiền
- trừ tiền
- cộng XP
- trừ XP
- thêm item
- xóa item
- tăng level
- giảm level
- sửa số sao

Bạn chỉ trả:

message
trustDelta
returnIntent
conversationState
`;


      // ======================================================
      // PROMPT
      // ======================================================

      const prompt = `
====================================================
THÔNG TIN KHÁCH / ĐƠN HÀNG
====================================================

${facts}

====================================================
LỊCH SỬ HỘI THOẠI
====================================================

${transcript}

====================================================
TIN NHẮN SHOP VỪA GỬI
====================================================

${JSON.stringify(playerMessage)}

====================================================
NHIỆM VỤ
====================================================

Hãy phản ứng như khách hàng thật
dựa trên toàn bộ ngữ cảnh trên.

Không được sử dụng câu trả lời mẫu.

Chỉ trả JSON hợp lệ.

Không markdown.

Không giải thích.

Format:

{
  "message": "Tin nhắn khách trả lời",
  "trustDelta": 0,
  "returnIntent": "maybe",
  "conversationState": "active"
}
`;


      // ======================================================
      // CALL GEMINI
      // ======================================================

      const {
        response,
        model
      } =
        await callGemini({
          prompt,
          systemInstruction
        });


      // ======================================================
      // READ RESPONSE
      // ======================================================

      const raw =
        String(
          response.text || ""
        ).trim();

      console.log("");
      console.log(
        `💬 ${customer.name} via ${model}`
      );

      console.log(raw);
      console.log("");


      // ======================================================
      // PARSE JSON
      // ======================================================

      let data;

      try {

        data =
          JSON.parse(raw);

      } catch (error) {

        console.error(
          "❌ GEMINI JSON PARSE ERROR"
        );

        console.error(raw);

        return res
          .status(502)
          .json({
            error:
              "invalid_gemini_json"
          });
      }


      // ======================================================
      // MESSAGE VALIDATION
      // ======================================================

      if (
        typeof data?.message !==
          "string" ||
        !data.message.trim()
      ) {

        return res
          .status(502)
          .json({
            error:
              "empty_gemini_message"
          });
      }

      data.message =
        data.message
          .trim()
          .slice(0, 1000);


      // ======================================================
      // TRUST VALIDATION
      // ======================================================

      data.trustDelta =
        Math.round(
          Number(
            data.trustDelta
          ) || 0
        );

      data.trustDelta =
        Math.max(
          -8,
          Math.min(
            8,
            data.trustDelta
          )
        );


      // ======================================================
      // RETURN INTENT VALIDATION
      // ======================================================

      if (
        ![
          "yes",
          "maybe",
          "no"
        ].includes(
          data.returnIntent
        )
      ) {

        data.returnIntent =
          "maybe";
      }


      // ======================================================
      // CONVERSATION STATE VALIDATION
      // ======================================================

      if (
        ![
          "active",
          "ended"
        ].includes(
          data.conversationState
        )
      ) {

        data.conversationState =
          "active";
      }


      // ======================================================
      // SEND TO GAME
      // ======================================================

      return res.json({

        message:
          data.message,

        trustDelta:
          data.trustDelta,

        returnIntent:
          data.returnIntent,

        conversationState:
          data.conversationState,

        // Debug để biết Gemini model nào trả lời.
        aiModel:
          model
      });


    } catch (error) {

      const status =
        getErrorStatus(error);

      console.error("");
      console.error(
        "========================================"
      );

      console.error(
        "❌ LITTLE LAUNDRY GEMINI ERROR"
      );

      console.error(
        "Status:",
        status
      );

      console.error(
        error
      );

      console.error(
        "========================================"
      );

      console.error("");


      // ================================================
      // KHÔNG FAKE NPC REPLY
      // ================================================
      // Nếu AI lỗi thì trả lỗi thật cho frontend.
      // Không tạo:
      // "Ừm tui hiểu..."
      // "Ủa rồi sao nữa..."
      // ================================================

      if (status === 429) {

        return res
          .status(503)
          .json({
            error:
              "gemini_rate_limited",
            message:
              "Gemini đang giới hạn lượt gọi."
          });
      }

      if (status === 503) {

        return res
          .status(503)
          .json({
            error:
              "gemini_busy",
            message:
              "Gemini đang quá tải tạm thời."
          });
      }

      return res
        .status(500)
        .json({
          error:
            "gemini_failed",
          message:
            error?.message ||
            "Gemini API failed."
        });
    }
  }
);



// ============================================================
// GAME FRONTEND
// ============================================================

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});


// ============================================================
// 404
// ============================================================

app.use((req, res) => {

  res.status(404).json({
    error:
      "not_found"
  });

});


// ============================================================
// START SERVER
// ============================================================

app.listen(
  PORT,

  () => {

    console.log("");
    console.log(
      "========================================"
    );

    console.log(
      " LITTLE LAUNDRY AI V49 - GEMINI"
    );

    console.log(
      "========================================"
    );

    console.log(
      ` Server: http://localhost:${PORT}`
    );

    console.log(
      ` Primary: ${PRIMARY_MODEL}`
    );

    console.log(
      ` Fallback: ${FALLBACK_MODEL}`
    );

    console.log(
      " NPC Context Chat: READY"
    );

    console.log(
      " Fixed Personality: OFF"
    );

    console.log(
      " Dialogue Tree: OFF"
    );

    console.log(
      " Fake NPC Fallback: OFF"
    );

    console.log(
      " Context Memory: 30 messages"
    );

    console.log(
      "========================================"
    );

    console.log("");
  }
);
