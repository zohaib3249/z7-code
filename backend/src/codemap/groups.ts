import type { Sym } from "./store.ts";
import { isTestFile } from "./types.ts";
import type { View } from "./view.ts";

// What a class or function is for, in the words of its framework: from what it extends, and what stands above it.

/** `base` = the last name of what it extends, `above` = decorators and attributes, `sign` = how it is made. */
const GROUPS: readonly { name: string; base?: RegExp; above?: RegExp; sign?: RegExp; path?: RegExp }[] = [
  { name: "Database models", base: /^(Model|AbstractUser|AbstractBaseUser|MPTTModel|TimeStampedModel|SQLModel|DeclarativeBase|Document|ApplicationRecord|NSManagedObject|HasFactory|RealmObject|DbContext)$|^db\.Model$/, above: /@(Entity|Table|Document|Model|Schema)\b|derive\([^)]*(Queryable|FromRow|DeriveEntityModel|Insertable)/, sign: /=\s*(await )?(mongoose\.model|sequelize\.define|pgTable|mysqlTable|sqliteTable|defineTable|new (mongoose\.)?Schema)\b/ },
  { name: "Data shapes", base: /^(BaseModel|Serializer|ModelSerializer|HyperlinkedModelSerializer|ListSerializer|Schema|TypedDict|BaseSettings|JsonResource|FormRequest|ActiveModel)$/, sign: /=\s*(z|yup|v|t)\.(object|strictObject|Object)\(/, above: /@(JsonSerializable|freezed|dataclass)\b/ },
  { name: "Controllers and views", base: /^(APIView|GenericAPIView|ViewSet|ModelViewSet|ReadOnlyModelViewSet|GenericViewSet|View|TemplateView|ListView|DetailView|CreateView|UpdateView|DeleteView|FormView|RedirectView|MethodView|Resource|HTTPEndpoint|RequestHandler|Controller|ControllerBase|ApplicationController|AbstractController|PageModel|Hub|(List|Create|Retrieve|Update|Destroy)\w*APIView)$/, above: /@(Controller|RestController|Resolver|WebSocketGateway)\b/ },
  { name: "Services", above: /@(Injectable|Service|Component|Singleton|lazySingleton|injectable)\b/, path: /services?\.[jt]s$|(^|\/)services\// },
  { name: "Repositories", base: /^(JpaRepository|CrudRepository|MongoRepository|PagingAndSortingRepository|Repository)$/, above: /@(Repository|Dao)\b/ },
  { name: "Background jobs", base: /^(ShouldQueue|ApplicationJob|BackgroundService|IHostedService|Task|WorkerHost|CoroutineWorker|Worker)$/, above: /@([\w.]*\.)?(task|shared_task|periodic_task|job|Cron|Interval|Processor|Process|Scheduled|KafkaListener|RabbitListener|dag|flow|asset|dramatiq\.actor|actor)\b/ },
  { name: "Signals and events", above: /@(receiver|OnEvent|EventPattern|MessagePattern|EventListener|event_handler|on_event|listens_for)\b|\.on_event\(/ },
  { name: "Commands", base: /^(BaseCommand|Command|CommandRunner)$/, above: /@([\w.]*\.)?(command|group|Command)\b/ },
  { name: "Middleware and guards", base: /^(MiddlewareMixin|BaseHTTPMiddleware|BasePermission|NestMiddleware|CanActivate|NestInterceptor|OncePerRequestFilter|IMiddleware|ActionFilterAttribute|BaseAuthentication)$/, path: /(^|\/)middlewares?(\/|\.\w+$)/ },
  { name: "Admin pages", base: /^(ModelAdmin|TabularInline|StackedInline|ImportExportModelAdmin)$/ },
  { name: "Forms and filters", base: /^(ModelForm|Form|FilterSet)$/ },
  { name: "State", base: /^(ChangeNotifier|StateNotifier|Notifier|AsyncNotifier|Cubit|Bloc|GetxController|ViewModel|AndroidViewModel|ObservableObject)$/, above: /@(riverpod|Observable|observable|HiltViewModel)\b/, sign: /=\s*(create(Slice|Store|Context|Api|WithEqualityFn)?|defineStore|atom|proxy|configureStore)(<|\()/ },
];

export function groupsOf(view: View): { name: string; all: Sym[] }[] {
  if (view.groups) return view.groups;
  const found = new Map<string, Sym[]>();
  const put = (name: string, s: Sym) => found.set(name, [...(found.get(name) ?? []), s]);
  const bases = view.bases();
  /** Through classes of this repo: Order extends Base, Base extends Model. */
  const all = (s: Sym, deep = 0): string[] => {
    const own = bases.get(`${s.path}\0${s.id}`) ?? [];
    return deep > 4 ? own : own.flatMap((b) => [b, ...(view.byName.get(b) ?? []).filter((o) => o.id !== s.id && bases.has(`${o.path}\0${o.id}`)).slice(0, 2).flatMap((o) => all(o, deep + 1))]);
  };
  const kinds: Partial<Record<string, string>> = { component: "Components", hook: "Hooks", widget: "Widgets", enum: "Lists of values" };
  for (const list of view.byFile.values()) for (const s of list) {
    if (s.kind === "route" || isTestFile(s.path)) continue;
    const kind = kinds[s.kind];
    if (kind) put(kind, s);
    if (kind || (s.parent !== null && !/^(method|function)$/.test(s.kind)) || s.kind === "interface" || s.kind === "type") continue;
    const above = s.note;
    const extends_ = s.kind === "class" ? all(s) : [];
    const hit = GROUPS.find((g) => extends_.some((b) => g.base?.test(b)) || (above !== "" && g.above?.test(above)) || (s.kind === "constant" && g.sign?.test(s.sign))) ?? (s.parent === null && s.kind === "class" ? GROUPS.find((g) => g.path?.test(s.path)) : undefined);
    if (hit) put(hit.name, s);
  }
  const order = [...GROUPS.map((g) => g.name), "Components", "Widgets", "Hooks", "Lists of values"];
  view.groups = [...found].map(([name, list]) => ({ name, all: list.sort((a, b) => a.name.localeCompare(b.name)) })).sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  return view.groups;
}
