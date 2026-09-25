import passport from "passport";
//@ts-ignore
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { prisma } from "../utils/prisma.js";
import type { SessionUser } from "../utils/session.js";
import './passport.js'

const clientID = process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
const callbackURL =
  process.env.GOOGLE_CALLBACK_URL ||
  "http://localhost:3001/api/v1/auth/oauth2/redirect/google";

/** True when the Google strategy has been registered. */
export const isGoogleConfigured = Boolean(clientID && clientSecret);

if (isGoogleConfigured) {
  passport.use(
    new GoogleStrategy(
      {
        clientID,
        clientSecret,
        callbackURL,
        scope: ["profile", "email"],
      },
      async (_accessToken: any, _refreshToken: any, profile: any, done: any) => {
        try {
          const email: string | undefined = profile.emails?.[0]?.value;

          if (!profile.id) {
            return done(new Error("Google account has no id"));
          }

          let user = await prisma.user.findFirst({
            where: {
              OR: [
                { googleId: profile.id },
                { name: profile.displayName },
              ],
            },
          });

          if (!user) {
            user = await prisma.user.create({
              data: {
                googleId: profile.id,
                name: profile.displayName,
              },
            });
          }

          if (!user.googleId) {
            user = await prisma.user.update({
              where: { id: user.id },
              data: { googleId: profile.id },
            });
          }

          const sessionUser: SessionUser = {
            id: user.id,
            name: user.name,
            email: email ?? null,
            googleId: user.googleId,
            isAdmin: user.isAdmin,
          };

          return done(null, sessionUser);
        } catch (err) {
          return done(err);
        }
      }
    )
  );
} else {
  console.warn(
    "[auth-service] GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set - Google login disabled, dummy login still available."
  );
}
