import { createClient } from "@supabase/supabase-js";
import { notifyUsers } from "../../../../lib/serverNotify";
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
// فيه: المهام المعلقة + التواريخ الهامة للعملاء فقط (الإقرارات المستحقة مش بتتبعت هنا)
export async function GET(req) {
  const auth = req.headers.get("authorization") || "";
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) return Response.json({ error: "الإشعارات مش متظبطة بعد (متغيرات البيئة ناقصة)" }, { status: 503 });

  try {
    const [{ data: clients }, { data: tasks }, { data: managers }] = await Promise.all([
      supabaseAdmin.from("clients").select("*"),
      supabaseAdmin.from("tasks").select("text, priority, to_user, status, created_at").neq("status", "معتمد التنفيذ").order("created_at", { ascending: true }),
      supabaseAdmin.from("profiles").select("id, role").in("role", ["مدير", "أدمن"]),
    ]);

    const reminders = buildReminders(clients || []); // التواريخ الهامة فقط (قربت خلال 14 يوم أو اتأخرت)
    const pendingTasks = tasks || [];                // المهام اللي لسه متعتمدتش

    if (reminders.length === 0 && pendingTasks.length === 0) {
      return Response.json({ ok: true, sent: false, reason: "لا توجد مهام أو تواريخ هامة اليوم" });
    }

    const lines = [];
    if (pendingTasks.length > 0) {
      lines.push(`المهام المعلقة (${pendingTasks.length}):`);
      pendingTasks.slice(0, 20).forEach((t) => {
        const txt = t.text.length > 70 ? t.text.slice(0, 70) + "…" : t.text;
        lines.push(`- ${t.priority === "عاجل" ? "[عاجل] " : ""}${txt} (إلى: ${t.to_user} - ${t.status})`);
      });
      if (pendingTasks.length > 20) lines.push(`... و ${pendingTasks.length - 20} مهام أخرى`);
    }
    if (reminders.length > 0) {
      if (lines.length > 0) lines.push("");
      lines.push(`تواريخ هامة (${reminders.length}):`);
      reminders.slice(0, 30).forEach((r) => lines.push(`- ${r.clientName}: ${r.type} (${r.diff < 0 ? `متأخر ${Math.abs(r.diff)} يوم` : `باقي ${r.diff} يوم`})`));
      if (reminders.length > 30) lines.push(`... و ${reminders.length - 30} تواريخ أخرى`);
    }

    const managerIds = (managers || []).map((m) => m.id);
    await notifyUsers(supabaseAdmin, managerIds, "ملخص التنبيهات اليومي", lines.join("\n"), "/dashboard");

    return Response.json({ ok: true, sent: true, remindersCount: reminders.length, tasksCount: pendingTasks.length });
  } catch (e) {
    console.error("daily digest cron error:", e);
    return Response.json({ error: e.message }, { status: 500 });
  }
}
