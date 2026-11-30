
import { useNavigate, useLocation } from "react-router-dom";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ThemeToggle";
import { 
  LayoutDashboard, 
  School, 
  Users, 
  UserCog, 
  BookOpen, 
  GraduationCap,
  User,
  ClipboardList,
  BarChart3,
  MessageSquare,
  LogOut,
  Calendar,
  UserCheck,
  Users2,
  UserRound,
  ShieldCheck,
  FileSignature,
  Megaphone
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { inscripcionesApi } from "@/api/inscripciones";
import { useAvisoNovedades } from "@/hooks/useNovedades";
import { ROL, ROLES_GLOBALES } from "@/hooks/useUserForm";

export function AppSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, logout, hasPermission } = useAuth();
  const { setOpenMobile } = useSidebar();

  /**
   * Inscripciones o mensualidades por revisar: un punto rojo en el menú, sin
   * número (cliente, 2026-11-16; los números van en las pestañas de
   * /inscripciones). Solo para el Propietario (2026-10-20: el representante
   * también tiene editar, para las suyas, y no debe verlo); para el resto no
   * hay ni una llamada. Se repite cada minuto: los pagos de mensualidad
   * llegan aunque las inscripciones estén cerradas. La clave empieza por
   * 'inscripciones', así que aprobar o rechazar la refresca al momento.
   */
  const puedeAprobar =
    hasPermission("inscripciones", "editar") &&
    (user?.roles.some((r) => r.rol_id === ROL.PROPIETARIO) ?? false);
  const aviso = useQuery({
    queryKey: ["inscripciones", "aviso-menu"],
    queryFn: () => inscripcionesApi.aviso(),
    enabled: puedeAprobar,
    refetchInterval: 60_000,
  });
  /** Novedades nuevas desde la última vista: solo Propietario y Admin. */
  const esGlobal = user?.roles.some((r) => ROLES_GLOBALES.includes(r.rol_id)) ?? false;
  const avisoNovedades = useAvisoNovedades(esGlobal && hasPermission("novedades", "ver"));

  const avisos: Record<string, number> = {
    "/inscripciones": (aviso.data?.pendientes ?? 0) + (aviso.data?.mensualidades ?? 0),
    "/novedades": avisoNovedades.data?.nuevas ?? 0,
  };
  /** Los que llevan solo el punto, sin número. */
  const soloPunto = new Set(["/inscripciones"]);

  const handleLogout = async () => {
    try {
      await logout();
    } catch (error) {
      console.error("Logout error:", error);
    }
  };

  const handleNavigation = (path: string) => {
    navigate(path);
    // Auto-close sidebar on mobile after navigation
    if (window.innerWidth < 640) {
      setOpenMobile(false);
    }
  };

  const allMenuItems = [
    { title: "Tablero", path: "/dashboard", icon: LayoutDashboard, module: "dashboard" },
    { title: "Usuarios", path: "/usuarios", icon: Users, module: "usuarios" },
    { title: "Colegios", path: "/colegios", icon: School, module: "colegios" },
    { title: "Actividades", path: "/actividades", icon: BookOpen, module: "actividades" },
    { title: "Disciplinas", path: "/disciplinas", icon: Calendar, module: "disciplinas" },
    { title: "Entrenadores", path: "/entrenadores", icon: UserCog, module: "entrenadores" },
    { title: "Alumnos", path: "/estudiantes", icon: GraduationCap, module: "estudiantes" },
    { title: "Evaluaciones", path: "/evaluaciones", icon: ClipboardList, module: "evaluaciones" },
    { title: "Asistencias Alumnos", path: "/asistencias", icon: UserCheck, module: "asistencias_estudiantes" },
    { title: "Asistencias Entrenadores", path: "/asistencias/entrenadores", icon: Users2, module: "asistencias_entrenadores" },
    { title: "Representantes", path: "/representantes", icon: UserRound, module: "representantes" },
    { title: "Inscripciones", path: "/inscripciones", icon: FileSignature, module: "inscripciones" },
    { title: "Encuestas", path: "/encuestas", icon: MessageSquare, module: "encuestas" },
    { title: "Novedades", path: "/novedades", icon: Megaphone, module: "novedades" },
    { title: "Reportes", path: "/reportes", icon: BarChart3, module: "reportes" },
    { title: "Perfil", path: "/perfil", icon: User, module: "perfil" },
    { title: "Permisos", path: "/permisos", icon: ShieldCheck, module: "permisos" },
  ];

  const mainMenuItems = allMenuItems.filter(item => hasPermission(item.module));

  return (
    <Sidebar>
      <SidebarHeader className="flex items-center justify-between p-4">
        <h2 className="text-xl font-bold">Activa Reforce</h2>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Menú Principal</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {mainMenuItems.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton 
                    isActive={location.pathname === item.path}
                    onClick={() => handleNavigation(item.path)}
                    tooltip={item.title}
                    className={`
                      ${location.pathname === item.path 
                        ? 'bg-sidebar-accent text-sidebar-accent-foreground font-medium border-l-4 border-sidebar-primary dark:bg-red-500/20 dark:text-red-300 dark:border-red-500' 
                        : 'hover:bg-sidebar-accent/50 hover:text-sidebar-accent-foreground'
                      }
                      transition-all duration-200
                    `}
                  >
                    <span className="relative flex">
                      <item.icon className="h-4 w-4" />
                      {(avisos[item.path] ?? 0) > 0 && (
                        // Con el menú plegado solo se ve el icono: el punto va encima.
                        <span className="absolute -right-1 -top-1 hidden h-2 w-2 rounded-full bg-destructive group-data-[collapsible=icon]:block" />
                      )}
                    </span>
                    <span>{item.title}</span>
                    {(avisos[item.path] ?? 0) > 0 &&
                      (soloPunto.has(item.path) ? (
                        <span
                          className="ml-auto h-2.5 w-2.5 rounded-full bg-destructive group-data-[collapsible=icon]:hidden"
                          role="status"
                          aria-label="Hay pendientes por revisar"
                        />
                      ) : (
                        <span
                          className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] font-semibold text-destructive-foreground"
                          aria-label={`${avisos[item.path]} pendientes`}
                        >
                          {avisos[item.path]}
                        </span>
                      ))}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="p-4">
        <div className="flex flex-col space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2 min-w-0 flex-1">
              {user && (
                <span className="text-sm truncate">
                  {user.usu_nombre}
                </span>
              )}
            </div>
            <ThemeToggle />
          </div>
          <Button 
            onClick={handleLogout} 
            variant="outline"
            size="sm"
            className="w-full justify-start text-destructive border-destructive hover:bg-destructive hover:text-destructive-foreground"
          >
            <LogOut className="mr-2 h-4 w-4" />
            Cerrar Sesión
          </Button>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}
