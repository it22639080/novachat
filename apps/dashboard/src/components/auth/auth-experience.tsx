"use client";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { MotionConfig } from "framer-motion";
import { ArrowUpRight, Bot, MessageCircle, Sparkles, Store } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";

export function AuthExperience({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const registering = pathname === "/register";
  return (
    <MotionConfig reducedMotion="user">
      <div className="nova-ui nova-auth">
        <section className="nova-auth-main">
          <header className="nova-auth-nav">
            <Link href="/login" className="nova-wordmark" aria-label="NovaChat sign in">
              <BrandMark />
              <span>
                novachat<span className="nova-wordmark-dot">.</span>
              </span>
            </Link>
            <ThemeToggle />
          </header>
          <main id="main-content" className="nova-auth-content" key={pathname}>
            <div className="nova-auth-eyebrow">
              <span /> YOUR BUSINESS, CONNECTED
            </div>
            {children}
          </main>
          <footer className="nova-auth-footer">
            <span>Built for your next chapter.</span>
            <span>
              NovaChat AI <Sparkles size={13} aria-hidden="true" />
            </span>
          </footer>
        </section>
        <aside className="nova-auth-story" aria-label="About NovaChat">
          <Image
            src="/images/nova-orbit.png"
            alt=""
            fill
            priority
            sizes="(min-width: 1024px) 48vw, 1px"
            className="nova-auth-art"
          />
          <div className="nova-auth-story-top">
            <span className="nova-story-label">
              <span /> THE CONNECTED BUSINESS
            </span>
            <ArrowUpRight size={22} aria-hidden="true" />
          </div>
          <div className="nova-auth-caption">
            <div className="nova-story-icons" aria-hidden="true">
              <MessageCircle />
              <span />
              <Bot />
              <span />
              <Store />
            </div>
            <h2>
              {registering ? (
                <>
                  Small beginnings.
                  <br />
                  <em>Extraordinary possibilities.</em>
                </>
              ) : (
                <>
                  Less busywork.
                  <br />
                  <em>More possibility.</em>
                </>
              )}
            </h2>
            <p>
              Conversations, customers, and commerce.
              <br />A little intelligence. Everything connected.
            </p>
            <div className="nova-story-tags">
              <span>WhatsApp automation</span>
              <span>AI assistance</span>
              <span>Business tools</span>
            </div>
          </div>
        </aside>
      </div>
    </MotionConfig>
  );
}
