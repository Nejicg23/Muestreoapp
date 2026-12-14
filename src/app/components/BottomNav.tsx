"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Layers, Smartphone, Upload, Shield, AlertTriangle, FileText, Scale } from "lucide-react";
import { checkCurrentUser } from "@/app/actions/auth";

type UserRole = "admin" | "auditor" | "operator" | null;

const baseNavItems = [
  { href: "/", icon: Layers, label: "Sesiones" },
  { href: "/inventario-rapido", icon: Smartphone, label: "Rápido" },
  { href: "/faltantes-sobrantes", icon: Scale, label: "Faltantes" },
  { href: "/novedades", icon: AlertTriangle, label: "Novedades" },
  { href: "/importar", icon: Upload, label: "Importar" },
];

export default function BottomNav({ initialRole = null }: { initialRole?: UserRole }) {
  const pathname = usePathname();
  const [clientRole, setClientRole] = useState<UserRole | undefined>(undefined);
  const role = clientRole !== undefined ? clientRole : initialRole;

  // Solo consultar al servidor si el layout aún no tenía el rol (ej. justo tras navegar desde /login)
  useEffect(() => {
    if (pathname === "/login" || pathname?.startsWith("/compartir")) return;
    if (initialRole !== null || clientRole !== undefined) return;
    let cancelled = false;
    checkCurrentUser()
      .then((user) => {
        if (!cancelled) {
          setClientRole(user?.role ?? null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pathname, initialRole, clientRole]);

  // No mostrar navegación en login ni en reportes públicos compartidos
  if (pathname === "/login" || pathname?.startsWith("/compartir")) {
    return null;
  }

  const trailingItem =
    role === "admin"
      ? { href: "/admin", icon: Shield, label: "Admin" }
      : { href: "/reportes", icon: FileText, label: "Reportes" };

  const navItems = [...baseNavItems, trailingItem];

  return (
    <nav
      className="fixed bottom-0 left-0 right-0 z-50 bg-[#0C0C0E]/95 backdrop-blur-md border-t border-white/[0.08]"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <div className="flex items-center justify-around h-16 max-w-xl mx-auto px-1">
        {navItems.map(({ href, icon: Icon, label }) => {
          const isActive = href === "/" ? pathname === "/" : pathname?.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={`
                flex flex-col items-center justify-center gap-1 flex-1 min-w-0 h-full px-0.5 py-1
                transition-colors duration-150 select-none
                ${isActive ? "" : "text-[#71717A] hover:text-[#A1A1AA]"}
              `}
            >
              <div
                className={`
                  relative flex items-center justify-center w-10 h-7 rounded-full transition-colors duration-150
                  ${isActive ? "bg-white/10 text-white" : "hover:bg-white/[0.04]"}
                `}
              >
                <Icon
                  size={17}
                  className={`transition-colors duration-150 ${
                    isActive ? "text-white" : "text-[#71717A]"
                  }`}
                  strokeWidth={isActive ? 2.25 : 1.75}
                />
              </div>
              <span
                className={`text-[10px] tracking-tight leading-none truncate max-w-full transition-colors duration-150 ${
                  isActive
                    ? "text-white font-semibold"
                    : "text-[#71717A] font-normal"
                }`}
              >
                {label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
