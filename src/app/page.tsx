import { Suspense } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { browserOwner } from "@/server/access";
import { currentSession, customerMode, OwnerLinkRequired, providers } from "@/server/customer-auth";
import { SignIn } from "@/auth/sign-in";
import { CustomerSession } from "@/auth/session";
import "@openuidev/react-ui/styles/index.css";
import "./screen.css";
import { LaunchFrame } from "./launch";
import { LaunchWorkspace } from "./launch-workspace";

export const dynamic = "force-dynamic";

type PageProps = { searchParams: Promise<{ authError?: string }> };

export default function Page(props: PageProps) {
  // An automatic loading.tsx boundary here would flush HTTP 200 before the
  // private preview's notFound(). Only customer mode can stream before auth.
  const content = <SessionPage {...props}/>;
  return customerMode() ? <Suspense fallback={<LaunchFrame/>}>{content}</Suspense> : content;
}

async function SessionPage({ searchParams }: PageProps) {
  let session;
  try {
    session = await currentSession(await headers());
  } catch (error) {
    if (!customerMode()) throw error;
    return <SignIn google={false} emailOtp={false} error={error instanceof OwnerLinkRequired
      ? "Sign in through Cloudflare Access with the original account to link this workspace."
      : "We couldn’t verify your session. Please reload and try again."}/>;
  }
  if (!session) {
    if (!customerMode()) notFound();
    const failed = (await searchParams).authError;
    return <SignIn {...providers()} error={failed ? "Google sign-in didn’t finish. Try again or use a different sign-in method." : undefined}/>;
  }
  const owner = await browserOwner(session.subject);
  const workspace = <LaunchWorkspace key={owner} owner={owner} integrations={session.integrations}
    transcription={Boolean(process.env.APP_ID && process.env.OPENAI_API_KEY?.trim())}
    configured={Boolean(process.env.APP_ID && process.env.THESYS_API_KEY)} />;
  return session.account
    ? <CustomerSession key={owner} owner={owner} {...session.account}>{workspace}</CustomerSession>
    : workspace;
}
