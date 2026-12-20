import { useEffect, useRef, useState } from "react";
import { Message, RecruiterProfile } from "./recruiter-model";

export function useRecruiterWorkspace() {
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content:
        "Hello! Ask anything about Divyesh's published portfolio, experience, skills, or active resume.",
      sources: ["portfolio", "resume"],
    },
  ]);
  const [profile, setProfile] = useState<RecruiterProfile | null>(null);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/recruiter/profile", { cache: "no-store" })
      .then((res) =>
        res.ok ? (res.json() as Promise<RecruiterProfile>) : null,
      )
      .then((data) => {
        if (active && data) setProfile(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const askQuestion = async (raw: string) => {
    const question = raw.trim();
    if (!question || isLoading) return;

    setInput("");
    setIsLoading(true);
    setMessages((prev) => [...prev, { role: "user", content: question }]);

    try {
      const res = await fetch("/api/recruiter/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });

      if (res.ok) {
        const data = (await res.json()) as {
          answer: string;
          sources?: string[];
        };
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: data.answer, sources: data.sources },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: "Error generating recruiter response.",
          },
        ]);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Network error reaching Recruiter AI." },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  return {
    profile,
    messages,
    messagesEndRef,
    askQuestion,
    input,
    setInput,
    isLoading,
  };
}
export type RecruiterWorkspace = ReturnType<typeof useRecruiterWorkspace>;
