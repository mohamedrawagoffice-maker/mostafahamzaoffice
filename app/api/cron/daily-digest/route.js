import { createClient } from "@supabase/supabase-js";
import { notifyUsers, sendEmailTo } from "../../../../lib/serverNotify";
import { buildReminders } from "../../../../lib/helpers";

// بيتعمل جوه الدالة نفسها بدل المستوى الأعلى للملف، عشان مياخدش الموقع كله وقت البناء (build)
// لو متغيرات البيئة لسه مش متظبطة في Vercel
function getSupabaseAdmin() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
}

// بيتنادى مرة كل يوم (عن طريق Vercel Cron) وبيبعت ملخص واحد للمدير/الأدمن
// فيه: التواريخ الهامة للعملاء اللي قربت/اتأخرت (من غير الإقرارات)
export async function GET(req) {
  const auth = req.headers.get("authorization") || "";
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  // أيام وتوقيت الإرسال محددين في vercel.json (الأحد للخميس الصبح). أي تشغيل يدوي بيبعت فورًا.

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return Response.json({ error: "الإشعارات مش متظبطة بعد (متغيرات البيئة ناقصة)" }, { status: 503 });

  try {
    const [{ data: clients }, { data: managers }] = await Promise.all([
      supabaseAdmin.from("clients").select("*"),
      supabaseAdmin.from("profiles").select("id, role").in("role", ["مدير", "أدمن"]),
    ]);

    // التواريخ الهامة بس (قربت خلال 14 يوم أو اتأخرت) — من غير الإقرارات
    const reminders = buildReminders(clients || []);
    if (reminders.length === 0) {
      return Response.json({ ok: true, sent: false, reason: "لا يوجد تواريخ هامة اليوم" });
    }

    const lines = ["تواريخ هامة:"];
    reminders.slice(0, 30).forEach((r) =>
      lines.push(`- ${r.clientName}: ${r.type} (${r.diff < 0 ? `متأخر ${Math.abs(r.diff)} يوم` : r.diff === 0 ? "اليوم" : `باقي ${r.diff} يوم`})`)
    );
    const title = "ملخص التواريخ الهامة اليومي";
    const body = lines.join("\n");

    const managerIds = (managers || []).map((m) => m.id);
    await notifyUsers(supabaseAdmin, managerIds, title, body, "/clients");

    // إيميلات إضافية (مفصولة بفاصلة) بتستلم نفس الملخص — من متغير DIGEST_EXTRA_EMAILS في Vercel
    const extraEmails = (process.env.DIGEST_EXTRA_EMAILS || "").split(",").map((e) => e.trim()).filter(Boolean);
    await Promise.all(extraEmails.map((e) => sendEmailTo(e, title, body)));

    return Response.json({ ok: true, sent: true, remindersCount: reminders.length });
  } catch (e) {
    console.error("daily digest cron error:", e);
    return Response.json({ error: e.message }, { status: 500 });
  }
}
