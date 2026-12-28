import type { SVGProps } from "react";
import { Icon as Drawn, type IconName } from "../ui/icons.tsx";

/** The names are those of lucide, which agents know by heart. */
export type IconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & { size?: number };
const draw = (d: string) =>
  function Icon({ size = 16, className = "", ...rest }: IconProps) {
    return (
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`inline-block shrink-0 ${className}`} {...rest}>
        <path d={d} />
      </svg>
    );
  };
const own = (name: IconName) =>
  function Icon({ size = 16, className = "" }: IconProps) {
    return <Drawn name={name} size={size} className={`inline-block ${className}`} />;
  };

export const Plus = own("plus");
export const Minus = own("minus");
export const X = own("close");
export const Check = own("check");
export const ChevronRight = own("right");
export const ChevronDown = own("down");
export const ArrowLeft = own("back");
export const Search = own("search");
export const Clock = own("clock");
export const Play = own("play");
export const File = own("file");
export const FileText = own("file");
export const Folder = own("folder");
export const GitBranch = own("branch");
export const Code = own("code");
export const Terminal = own("terminal");
export const Table = own("table");
export const Image = own("picture");
export const Lock = own("lock");
export const Settings = own("gear");
export const BookOpen = own("book");
export const MessageSquare = own("comment");
export const RefreshCw = own("refresh");
export const Pin = own("pin");
export const Lightbulb = own("brainstorm");
export const ExternalLink = own("open");
export const Share2 = own("flows");
export const Info = draw("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01");
export const AlertCircle = draw("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5v5M12 16h.01");
export const AlertTriangle = draw("M12 4 2.8 19.5h18.4zM12 10v4M12 17h.01");
export const CheckCircle = draw("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 12.2l2.4 2.4 4.6-5");
export const XCircle = draw("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9 9l6 6M15 9l-6 6");
export const ChevronLeft = draw("m15 6-6 6 6 6");
export const ChevronUp = draw("m6 15 6-6 6 6");
export const ArrowRight = draw("M5 12h14M13 6l6 6-6 6");
export const ArrowUp = draw("M12 19V5M6 11l6-6 6 6");
export const ArrowDown = draw("M12 5v14M6 13l6 6 6-6");
export const TrendingUp = draw("M3 17l6-6 4 4 8-8M15 7h6v6");
export const TrendingDown = draw("M3 7l6 6 4-4 8 8M15 17h6v-6");
export const BarChart3 = draw("M4 4v16h16M9 16v-5M13.5 16V7M18 16v-7");
export const LineChart = draw("M4 4v16h16M8 14l3.5-4 3 3L20 7");
export const PieChart = draw("M12 3v9h9a9 9 0 1 1-9-9zM16 3.9A9 9 0 0 1 20.1 8H16z");
export const Activity = draw("M3 12h4l3-8 4 16 3-8h4");
export const Zap = draw("M13 3 5 13.5h6L10 21l9-11h-6.5z");
export const Flame = draw("M12 3c.5 3.5 5 5.5 5 10.500a5 5 0 0 1-10 0c0-2 1-3 2-4 .3 1.2 1 2 2 2 .8-2.8-.3-5.5 1-8.500z");
export const Star = draw("m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.900L3.5 9.700l5.9-.8z");
export const Heart = draw("M12 20S4 15 4 9.300A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.300C20 15 12 20 12 20z");
export const Users = draw("M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.500a3.5 3.5 0 0 1 0 6.500M18.5 14.200A6.5 6.5 0 0 1 21.5 20");
export const User = draw("M12 11.500a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.500a7.5 7.5 0 0 1 15 0");
export const Calendar = draw("M4 6h16v14H4zM4 10.500h16M8.5 3.500V7M15.5 3.500V7");
export const Database = draw("M4.5 6c0-1.7 3.4-3 7.5-3s7.5 1.3 7.5 3-3.4 3-7.5 3-7.5-1.3-7.5-3zM4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3");
export const Server = draw("M4 4h16v6.500H4zM4 13.500h16V20H4zM7.5 7.200h.01M7.5 16.700h.01");
export const Cloud = draw("M7 18.500a4 4 0 0 1-.5-8 5.5 5.5 0 0 1 10.7-1A4.5 4.5 0 0 1 17 18.500z");
export const Globe = draw("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3.5 6 3.5 9s-.5 6-3.5 9c-3-3-3.5-6-3.5-9S9 6 12 3z");
export const Package = draw("m12 3 8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.5 8-4.500M12 12v9");
export const Box = Package;
export const Layers = draw("m12 3.5 9 4.5-9 4.500L3 8zM3 12l9 4.5 9-4.500M3 16l9 4.5 9-4.5");
export const Filter = draw("M3.5 5h17l-6.7 8v5.500L10.2 20v-7z");
export const Bug = draw("M8 9a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0zM8 12H4M20 12h-4M8.5 7 6 4.500M15.5 7 18 4.500M8.5 16.5 5.5 19M15.5 16.500l3 2.500M12 9v10");
export const Eye = draw("M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z");
export const Trash = draw("M4 7h16M9.5 7V4h5v3M6 7l1 13h10l1-13M10 11v5.500M14 11v5.5");
export const Trash2 = Trash;
export const Pencil = draw("M4 20l1-4.500L16.5 4 20 7.5 8.5 19zM14 6.5 17.5 10");
export const Copy = draw("M8.5 8.500h11v11h-11zM15.5 8.500v-4h-11v11h4");
export const Target = draw("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01");
export const Shield = draw("M12 3 4.5 6v5.500c0 4.5 3 8 7.5 9.5 4.5-1.5 7.5-5 7.5-9.500V6z");
export const DollarSign = draw("M12 3v18M16.5 7.500C16 6 14.5 5.2 12 5.200c-2.7 0-4.5 1.2-4.5 3.2 0 4.7 9.5 2.2 9.5 7 0 2.2-2 3.4-5 3.4-2.8 0-4.6-1-5-2.9");
export const Rocket = draw("M12 15.5 8.5 12C9.5 7 13 3.5 20 4c.5 7-3 10.5-8 11.500zM8.5 12H5l2-3.500h3M12 15.500V19l3.5-2v-3M15 9h.01M4 20c0-2 .7-3.3 2.5-3.5");
export const Sparkles = draw("m11 4 1.8 5.200L18 11l-5.2 1.800L11 18l-1.8-5.200L4 11l5.2-1.800zM18.5 3.500v4M20.5 5.500h-4M19 16.500v4M21 18.500h-4");
export const List = draw("M8.5 6H20M8.5 12H20M8.5 18H20M4 6h.01M4 12h.01M4 18h.01");
export const Hash = draw("M4.5 9h15M4.5 15h15M10 4 8 20M16 4l-2 16");
export const Tag = draw("M4 4h7.500L20 12.5 12.5 20 4 11.500zM8 8h.01");
export const Bell = draw("M6 16.500V11a6 6 0 0 1 12 0v5.500l1.5 1.500h-15zM10 20.500h4");
export const Home = draw("M4 11.5 12 4l8 7.500V20h-5.500v-5.500h-5V20H4z");
export const Link = draw("M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.7-5.700L12 7M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.7 5.700L12 17");
export const Mail = draw("M3.5 5.500h17v13h-17zM3.5 7l8.5 6.500L20.5 7");
export const Circle = draw("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z");
export const Pause = draw("M8.5 5v14M15.5 5v14");
export const GitCommit = draw("M12 15.500a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 12h5.500M15.5 12H21");
export const GitPullRequest = draw("M6 8.500a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM6 20.500a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18 20.500a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM6 8.500v7M18 15.500V9a3 3 0 0 0-3-3h-3.500M13.5 3.5 11 6l2.5 2.5");
export const Truck = draw("M3 6h11v10H3zM14 9.500h4l3 3.500v3h-7M7 18.500a1.750 1.750 0 1 0 0-3.500 1.750 1.750 0 0 0 0 3.500zM17 18.500a1.750 1.750 0 1 0 0-3.500 1.750 1.750 0 0 0 0 3.500z");
export const Euro = draw("M18 6.500A7 7 0 1 0 18 17.500M3.5 10.500H14M3.5 13.500H12");
export const RotateCcw = draw("M4 5v5h5M4.5 10A8 8 0 1 1 4 13.500");
export const MapPin = draw("M12 21s7-6.200 7-11.500a7 7 0 0 0-14 0C5 14.800 12 21 12 21zM12 12a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z");
export const CreditCard = draw("M3 5.500h18v13H3zM3 10h18M7 15h3");
export const Smartphone = draw("M7 3h10v18H7zM11 18h2");
export const Monitor = draw("M3 4.5h18v11.500H3zM9 20h6M12 16v4");
export const Cpu = draw("M7 7h10v10H7zM10 3.500V7M14 3.500V7M10 17v3.500M14 17v3.500M3.5 10H7M3.5 14H7M17 10h3.500M17 14h3.500");
export const HardDrive = draw("M3 13.500h18V19H3zM3 13.500 6 5h12l3 8.500M7 16.250h.01");
export const Key = draw("M8 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM11 12.500 19.5 4M16 7.500l3 3");
