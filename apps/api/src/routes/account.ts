import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { admin, body, recentSignIn, type App } from "../lib/ctx.js";

/** Delete my account: erase_account() hands my work over and anonymises me, then the sign-in account is renamed and banned. */
export default function routes(app: App) {
  app.delete("/v1/account", async (c) => {
    const id = c.get("userId");
    const { email } = await body(c, z.object({ email: z.string().max(320) }));
    const { data, error } = await admin.auth.admin.getUserById(id);
    if (error) throw error;
    if (!data.user.email || email.trim().toLowerCase() !== data.user.email.toLowerCase()) throw new HTTPException(400, { message: "Type the email address of your account to confirm" });

    recentSignIn(c, data.user);

    const { error: erased } = await admin.rpc("erase_account", { p_user: id });
    if (erased) {
      // the one refusal a person can act on; anything else is ours
      if (/^you are the last admin of /.test(erased.message)) return c.json({ error: erased.message }, 409);
      throw erased;
    }
    // no company record points at this row's address, so it can go; the row itself must stay (foreign keys)
    const meta = Object.fromEntries(Object.keys(data.user.user_metadata ?? {}).map((k) => [k, null]));
    const { error: banned } = await admin.auth.admin.updateUserById(id, {
      email: `deleted-${id}@deleted.invalid`, email_confirm: true, password: randomUUID() + randomUUID(), user_metadata: meta, ban_duration: "876000h",
    });
    if (banned) throw banned; // erase_account() can run again: the person can simply retry
    return c.json({ ok: true });
  });
}
