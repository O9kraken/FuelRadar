import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Flag,
  Fuel,
  Heart,
  List,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  MapPinPlus,
  MessageSquare,
  Navigation,
  Phone,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  distance,
  labels,
  type City,
  type Place,
  type Point,
  type Route,
  type Outcome,
} from "../../packages/contracts/index.ts";
import { MapView, SearchBox, locate } from "./main";
import { Note, Sources, useNotes } from "./Signals";
import {
  hasDirectStatus,
  read,
  save,
  request,
  useStations,
  type Index,
} from "./data";
type Trip = { id: string; fuel: string; version: string; started: number };
function StatusLine({ p, city }: { p: Place; city: City }) {
  const network = p.source_kind === "api" && p.source_network;
  return (
    <div className={"status " + p.status}>
      <span>
        {p.status === "AVAILABLE" ? (
          <ShieldCheck size={18} />
        ) : (
          <Fuel size={16} />
        )}
        {labels[p.status]}
      </span>
      {p.observed_at && (
        <time dateTime={p.observed_at}>
          {network === "atan" ? "АТАН · " : network === "tes" ? "ТЭС · " : ""}
          {new Date(p.observed_at).toLocaleTimeString("ru", {
            hour: "2-digit",
            minute: "2-digit",
            second: network ? "2-digit" : undefined,
            timeZone: city.timezone,
          })}
        </time>
      )}
    </div>
  );
}
function navigation(p: Place) {
  const point = p.entrance ?? p.point;
  const target = point[1] + "," + point[0];
  return /iPhone|iPad/.test(navigator.userAgent)
    ? "https://maps.apple.com/?daddr=" + target + "&dirflg=d"
    : "https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=" +
        target;
}
const outcomes: Record<Outcome, string> = {
  success: "Да",
  empty: "Нет топлива",
  suspended: "Не продают",
  closed: "Закрыто",
  other: "Другое",
  unchecked: "Не проверял",
};
type Target = Pick<Place, "id" | "fuel_id" | "name" | "address">;
function Report({
  p,
  city,
  close,
  update,
  end,
}: {
  p: Target;
  city: City;
  close: () => void;
  update: () => void;
  end: () => void;
}) {
  const [negative, setNegative] = useState(false);
  const [fuel, pick] = useState(p.fuel_id);
  const [sent, setSent] = useState<Outcome>();
  const [error, setError] = useState("");
  const [busy, wait] = useState(false);
  const [guest] = useState(() => {
    const id = crypto.randomUUID();
    try {
      localStorage.removeItem("fr:guest");
      const session = sessionStorage.getItem("fr:guest") || id;
      sessionStorage.setItem("fr:guest", session);
      return session;
    } catch {
      return id;
    }
  });
  const [event, setEvent] = useState(() => crypto.randomUUID());
  async function submit(outcome: Outcome) {
    if (busy) return;
    if (outcome === "unchecked") {
      end();
      close();
      return;
    }
    wait(true);
    setError("");
    try {
      await request("/reports", {
        station_id: p.id,
        fuel_id: fuel,
        outcome,
        event,
        guest,
      });
      setSent(outcome);
      update();
    } catch (e) {
      setError(
        String(e).includes("429")
          ? "Вы недавно отправляли отчёт. Попробуйте позже."
          : "Отчёт не отправлен. Проверьте соединение и повторите.",
      );
    } finally {
      wait(false);
    }
  }
  async function withdraw() {
    try {
      await request("/reports/withdraw", { guest, event });
      setEvent(crypto.randomUUID());
      setSent(undefined);
      setNegative(false);
      update();
      setError("");
    } catch {
      setError("Не удалось отозвать. Повторите ещё раз.");
    }
  }
  function finish() {
    if (sent) end();
    close();
  }
  return (
    <dialog
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={finish}
    >
      <div className="heading">
        <h2>
          {sent
            ? "Спасибо за отчёт"
            : negative
              ? "Что произошло?"
              : "Удалось заправиться?"}
        </h2>
        <button className="icon" aria-label="Закрыть" onClick={finish}>
          <X />
        </button>
      </div>
      <p>
        {p.name} · {p.address}
      </p>
      {sent ? (
        <>
          <p>
            {sent === "success"
              ? "Покупка учтена как сообщение водителя."
              : "Отчёт отправлен на проверку."}
          </p>
          <button className="primary" onClick={finish}>
            Готово
          </button>
          <button className="link" onClick={withdraw}>
            Отозвать и исправить
          </button>
        </>
      ) : (
        <>
          <select
            aria-label="Вид топлива"
            value={fuel}
            onChange={(e) => pick(e.target.value)}
          >
            {city.fuels.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <div className="responses">
            {(negative
              ? ["empty", "suspended", "closed", "other"]
              : ["success", "no", "unchecked"]
            ).map((v) => (
              <button
                disabled={busy}
                className={v === "success" ? "primary" : "secondary"}
                key={v}
                onClick={() =>
                  v === "no" ? setNegative(true) : submit(v as Outcome)
                }
              >
                {v === "no" ? "Нет" : outcomes[v as Outcome]}
              </button>
            ))}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
function describe(p: Place) {
  switch (p.source_kind) {
    case "operator":
      return "Сотрудник АЗС";
    case "api":
      return "Данные оператора";
    case "driver":
      return "Сообщение водителя";
    default:
      return "Продажа этого топлива пока не подтверждена.";
  }
}
export function Explorer({
  city,
  index,
  change,
  dark,
}: {
  city: City;
  index: Index;
  change: () => void;
  dark: boolean;
}) {
  const [trip, setTrip] = useState<Trip | null>(() => {
    const t = read<Trip | null>("trip:" + city.id, null);
    if (t && Date.now() - t.started < 4 * 3600000 && t.started <= Date.now())
      return t;
    if (t) save("trip:" + city.id, null);
    return null;
  });
  const [fuel, setFuel] = useState(
    () =>
      trip?.fuel ||
      city.fuels.find(
        (f) =>
          new URLSearchParams(location.search).get("city") === city.id &&
          new URLSearchParams(location.search).get("fuel") === f.id,
      )?.id ||
      city.fuels.find((f) => f.id === read("fuel:" + city.country, ""))?.id ||
      "",
  );
  const [selected, select] = useState<string | undefined>(
    trip?.id ||
      new URLSearchParams(location.search).get("station") ||
      undefined,
  );
  const [list, showList] = useState(
    () =>
      !selected && new URLSearchParams(location.search).get("view") === "list",
  );
  const [pageSize, setPageSize] = useState(32);
  const [failed, fail] = useState(false);
  const [filter, filtering] = useState(false);
  const [only, confirmOnly] = useState(false);
  const [starred, starOnly] = useState(false);
  const [stars, setStars] = useState<string[]>(() => read("stars", []));
  const [query, search] = useState("");
  const [user, setUser] = useState<Point>();
  const [accuracy, setAccuracy] = useState<number>();
  const [focus, setFocus] = useState<Point>();
  const [pick, picking] = useState(false);
  const [bounds, area] = useState<number[]>();
  const [box, setBox] = useState<number[]>();
  const [notice, notify] = useState("");
  const [expanded, expand] = useState(false);
  const [report, reporting] = useState<Target>();
  function openReport({ id, fuel_id, name, address }: Place) {
    reporting({ id, fuel_id, name, address });
  }
  const [dismissed, dismiss] = useState(false);
  const [route, setRoute] = useState<Route>();
  const [routing, loading] = useState(false);
  const [range, setRange] = useState("");
  const { items, state, refresh } = useStations(city, fuel, index.events);
  const visible = useMemo(
    () =>
      items.filter(
        (p) => p.fuel_id === (fuel || "unspecified") || (!fuel && !p.fuel_id),
      ),
    [items, fuel],
  );
  useEffect(() => setPageSize(32), [fuel, query, only, starred, box, range]);
  const available = visible.filter((s) => s.status === "AVAILABLE").length;
  const direct = visible.filter(hasDirectStatus).length;
  const { notes, failed: notesFailed } = useNotes(
    city,
    fuel,
    !!index.notes && !index.demo && state === "ready",
  );
  const origin = user || city.center;
  const positiveNotes = visible.filter(
    (s) => s.status === "UNKNOWN" && notes.get(s.id)?.reported,
  ).length;
  const matches = useMemo(() => {
    const byTrust = (p: Place) =>
      p.status === "AVAILABLE"
        ? 0
        : p.status === "RECENTLY_REPORTED"
          ? 1
          : p.status === "LOW_STOCK"
            ? 2
            : p.status === "UNKNOWN" && notes.has(p.id)
              ? 3
              : ["UNKNOWN", "STALE"].includes(p.status)
                ? 4
                : 5;
    return visible
      .filter((p) => {
        const [x, y] = p.point;
        return (
          (!only || p.status === "AVAILABLE") &&
          (!starred || stars.includes(p.id)) &&
          (!box ||
            (x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3])) &&
          (!range || !user || distance(user, p.point) <= Number(range)) &&
          (p.name + " " + p.address)
            .toLowerCase()
            .includes(query.trim().toLowerCase())
        );
      })
      .sort(
        (a, b) =>
          byTrust(a) - byTrust(b) ||
          (a.status === "UNKNOWN" && b.status === "UNKNOWN"
            ? Number(!!notes.get(b.id)?.reported) -
                Number(!!notes.get(a.id)?.reported) ||
              Number(notes.has(b.id)) - Number(notes.has(a.id)) ||
              (notes.get(a.id)?.ageMinutes ?? 0) -
                (notes.get(b.id)?.ageMinutes ?? 0)
            : 0) ||
          distance(origin, a.point) - distance(origin, b.point),
      );
  }, [visible, stars, starred, query, box, only, range, user, origin, notes]);
  const best = matches.find((p) => p.status === "AVAILABLE");
  const p =
    (trip ? visible : matches).find((p) => p.id === (trip?.id || selected)) ??
    (!trip && !dismissed ? best : undefined);
  const changed = trip && p && p.version !== trip.version;
  const stopped =
    p &&
    [
      "CLOSED",
      "NOT_OFFERED",
      "SALE_SUSPENDED",
      "OUT_OF_STOCK",
      "CONFLICTING",
    ].includes(p.status);
  const checkFirst = p && !trip && ["UNKNOWN", "STALE"].includes(p.status);
  const alternative = matches.find(
    (s) => s.id !== p?.id && s.status === "AVAILABLE",
  );
  const liveFuel = city.fuels.find((f) => f.id === fuel);
  const current = useRef<string | undefined>(undefined);
  current.current = p?.id;
  function clear() {
    search("");
    confirmOnly(false);
    starOnly(false);
    setBox(undefined);
    setRange("");
    dismiss(false);
    select(undefined);
  }
  function choose(id: string) {
    if (trip && trip.id !== id) {
      notify("Сначала завершите текущую поездку.");
      return;
    }
    select(id);
    showList(false);
    setFocus(undefined);
    expand(false);
    notify("");
    filtering(false);
    dismiss(false);
  }
  function end() {
    setTrip(null);
    save("trip:" + city.id, null);
    setRoute(undefined);
    notify("");
  }
  function close() {
    select(undefined);
    dismiss(true);
    expand(false);
    notify("");
    history.replaceState(null, "", location.pathname);
  }
  function selectFuel(id: string) {
    if (trip) return;
    const url = new URL(location.href);
    if (url.searchParams.has("fuel")) {
      url.searchParams.set("fuel", id);
      history.replaceState(null, "", url.pathname + url.search);
    }
    save("fuel:" + city.country, id);
    setFuel(id);
    dismiss(false);
    expand(false);
    notify("");
  }
  function place(point: Point, precision?: number) {
    setUser(point);
    setFocus(point);
    setAccuracy(precision);
    picking(false);
    setBox(undefined);
    notify(
      distance(point, city.center) > 70
        ? "Вы далеко от выбранного города. Проверьте регион."
        : precision && precision > 300
          ? "Приблизительное положение, точность ±" +
            Math.round(precision) +
            " м"
          : "",
    );
  }
  async function gps() {
    notify("Определяем местоположение…");
    try {
      const { coords } = await locate();
      place([coords.longitude, coords.latitude], coords.accuracy);
    } catch {
      notify(
        failed
          ? "Геолокация недоступна. Найдите АЗС по адресу."
          : "Геолокация недоступна. Найдите АЗС по адресу или укажите точку на карте.",
      );
    }
  }
  useEffect(() => {
    navigator.permissions
      ?.query({ name: "geolocation" })
      .then((p) => {
        if (p.state === "granted") void gps();
      })
      .catch(() => {});
  }, []);
  async function start(target: Place) {
    loading(true);
    notify("");
    setFocus(undefined);
    try {
      const fresh = (await refresh()).find((s) => s.id === target.id);
      if (current.current !== target.id) return;
      if (!fresh || fresh.version !== target.version) {
        notify("Данные изменились. Проверьте статус перед выездом.");
        return;
      }
      const t = {
        id: target.id,
        version: fresh.version,
        fuel,
        started: Date.now(),
      };
      select(t.id);
      setTrip(t);
      save("trip:" + city.id, t);
      expand(false);
      showList(false);
      if (index.demo) {
        notify("Тестовая поездка. Внешняя навигация отключена.");
        return;
      }
      if (index.routing && user && read("routingConsent", false)) {
        try {
          setRoute(
            await request<Route>("/routes", {
              station_id: t.id,
              fuel_id: fuel,
              origin: user,
              consent: true,
            }),
          );
          return;
        } catch {
          notify("Расчёт недоступен. Можно открыть навигатор.");
        }
      }
      location.assign(navigation(fresh));
    } finally {
      loading(false);
    }
  }
  const [consent, setConsent] = useState(() => read("routingConsent", false));
  const activeFilter = only || starred || box || range;
  const statusText =
    state === "offline"
      ? "Нет связи. Показан сохранённый каталог"
      : state === "loading"
        ? "Проверяем наличие…"
        : !fuel
          ? "Выберите вид топлива"
          : available
            ? available + " подтверждено из " + city.count + " АЗС"
            : positiveNotes
              ? liveFuel?.name +
                " · наличие отмечали на " +
                positiveNotes +
                " АЗС"
              : direct
                ? "Продажа " + liveFuel?.name + " не подтверждена"
                : "Сейчас нет подтверждённых данных";
  const listOpen = list || (failed && !p);
  const star = p && stars.includes(p.id);
  const details = p && (
    <article className={"detail " + (expanded ? "expanded" : "")}>
      <div className="heading">
        <h2>{p.name}</h2>
        <button
          aria-label={star ? "Убрать из избранного" : "В избранное"}
          className="icon"
          onClick={() => {
            const s = star ? stars.filter((v) => v !== p.id) : [...stars, p.id];
            setStars(s);
            save("stars", s);
          }}
        >
          <Heart fill={star ? "currentColor" : "none"} />
        </button>
        <button
          aria-label={expanded ? "Свернуть" : "Подробнее"}
          className="icon"
          onClick={() => expand(!expanded)}
        >
          {expanded ? <ChevronDown /> : <ChevronUp />}
        </button>
        {!trip && (
          <button
            className="icon"
            aria-label="Закрыть карточку"
            onClick={close}
          >
            <X />
          </button>
        )}
      </div>
      {!(p.status === "UNKNOWN" && notes.has(p.id)) && (
        <StatusLine p={p} city={city} />
      )}
      <div className="address">{p.address}</div>
      {p.status === "UNKNOWN" && (
        <Note note={notes.get(p.id)} city={city} detail />
      )}
      {checkFirst && <Sources city={city} fuel={fuel} station={p} />}
      {changed && (
        <strong role="alert" className="warning">
          Данные изменились. Проверьте условия продажи.
        </strong>
      )}
      {route && (
        <p>
          {Math.ceil(route.duration / 60)} мин ·{" "}
          {(route.distance / 1000).toFixed(1)} км · © openrouteservice.org, OSM
          {p.valid_until &&
          Date.parse(p.valid_until) - Date.parse(p.server_time) <=
            route.duration * 1000
            ? " · Перепроверьте в пути"
            : ""}
        </p>
      )}
      {p.price && (
        <b>
          {(p.price.minor / 100).toLocaleString("ru", {
            style: "currency",
            currency: p.price.currency,
          })}{" "}
          / л{" "}
        </b>
      )}
      {p.queue && <span>Очередь ≈ {p.queue.minutes} мин</span>}
      {!p.entrance && <div className="hint">Точка АЗС · въезд не проверен</div>}
      {expanded && (
        <div className="more">
          <p>
            {describe(p)}{" "}
            {p.valid_until &&
              "· до " +
                new Date(p.valid_until).toLocaleTimeString("ru", {
                  timeZone: city.timezone,
                })}
          </p>
          {p.restrictions && (
            <p>
              {p.restrictions.corporate_only ? "Только для организаций " : ""}
              {p.restrictions.max_liters
                ? "Лимит " + p.restrictions.max_liters + " л "
                : ""}
              {p.restrictions.payment}
            </p>
          )}
          <p>
            {!p.price && "Цена неизвестна. "}
            {!p.queue && "Об очереди сведений нет."}
          </p>
          {p.phone && (
            <a href={"tel:" + p.phone}>
              <Phone size={16} />
              {p.phone}
            </a>
          )}
          <button
            className="link"
            onClick={() => {
              const url = new URL(location.href);
              url.search = "";
              url.searchParams.set("city", city.id);
              url.searchParams.set("station", p.id);
              if (fuel) url.searchParams.set("fuel", fuel);
              navigator.clipboard
                .writeText(url.href)
                .then(() => notify("Ссылка скопирована"))
                .catch(() => notify(url.href));
            }}
          >
            Скопировать ссылку
          </button>
        </div>
      )}
      {fuel ? (
        <div className="actions">
          {trip ? (
            <>
              <button className="primary" onClick={() => openReport(p)}>
                <Flag />
                Завершить поездку
              </button>
              <button
                aria-label="Отменить поездку"
                className="icon secondary"
                onClick={end}
              >
                <X />
              </button>
            </>
          ) : (
            <>
              {stopped ? (
                <button
                  className="primary"
                  onClick={() => {
                    clear();
                    showList(true);
                  }}
                >
                  Другие АЗС
                </button>
              ) : (
                <button
                  disabled={routing || state !== "ready"}
                  className="primary"
                  onClick={() => void start(p)}
                >
                  <Navigation />
                  {routing ? "Проверяем…" : "Маршрут"}
                </button>
              )}
              <button
                aria-label="Сообщить о заправке"
                className="icon secondary"
                onClick={() => openReport(p)}
              >
                <MessageSquare />
              </button>
            </>
          )}
        </div>
      ) : (
        <p>Для маршрута выберите топливо</p>
      )}
      {!trip && !checkFirst && <Sources city={city} fuel={fuel} station={p} />}
      {trip && !stopped && !index.demo && (
        <a className="link" href={navigation(p)}>
          Открыть навигатор
          <ArrowUpRight size={17} />
        </a>
      )}
      {changed && alternative && (
        <button
          className="link"
          onClick={() => {
            end();
            select(alternative.id);
          }}
        >
          Другой вариант · {alternative.name}
        </button>
      )}
    </article>
  );
  return (
    <>
      {report && (
        <Report
          p={report}
          city={city}
          end={end}
          close={() => reporting(undefined)}
          update={refresh}
        />
      )}
      <section
        className={
          "panel explore " +
          (listOpen ? "listing" : "") +
          (expanded || failed ? " full" : "")
        }
      >
        <div className="tools">
          <div className="toolbar">
            <button className="city" onClick={change}>
              <MapPin size={20} />
              {city.name}
              <ChevronDown size={17} />
            </button>
            <button
              className="toggle"
              aria-pressed={listOpen}
              onClick={() => {
                if (failed) fail(false);
                showList(!listOpen);
                filtering(false);
                expand(false);
              }}
            >
              {listOpen ? <MapIcon /> : <List />}
              {listOpen ? "Карта" : "Список"}
            </button>
          </div>
          <div className="fuelLine">
            <div className="fuels">
              {city.fuels.map((f) => (
                <button
                  aria-pressed={f.id === fuel}
                  key={f.id}
                  disabled={!!trip && f.id !== fuel}
                  onClick={() => selectFuel(f.id)}
                >
                  {f.name}
                </button>
              ))}
            </div>
            <button
              aria-label="Фильтры"
              aria-pressed={!!activeFilter || filter}
              className="icon"
              onClick={() => filtering(!filter)}
            >
              <SlidersHorizontal />
            </button>
          </div>
          {filter && (
            <div className="filterBox">
              {[
                [only, confirmOnly, "Подтверждённые"],
                [starred, starOnly, "Избранное"],
                ...(index.routing
                  ? [
                      [
                        consent,
                        (v: boolean) => {
                          save("routingConsent", v);
                          setConsent(v);
                        },
                        "Передавать координаты в openrouteservice для маршрута",
                      ],
                    ]
                  : []),
              ].map(([value, fn, title]) => (
                <label key={String(title)}>
                  <input
                    type="checkbox"
                    checked={!!value}
                    onChange={(e) =>
                      (fn as (v: boolean) => void)(e.target.checked)
                    }
                  />
                  {String(title)}
                </label>
              ))}
              {user && (
                <label>
                  Запас хода, км
                  <input
                    placeholder="Любой"
                    type="number"
                    min="1"
                    value={range}
                    onChange={(e) => setRange(e.target.value)}
                  />
                </label>
              )}
              {range && (
                <small>Ориентир по прямой. Дорога может быть длиннее.</small>
              )}
              <button className="link" onClick={clear}>
                Сбросить фильтры
              </button>
            </div>
          )}
          {(listOpen || !p) && (
            <SearchBox
              placeholder="Название или адрес АЗС"
              value={query}
              set={(v) => {
                search(v);
                showList(true);
              }}
            />
          )}
        </div>
        <div className="bottom">
          {failed && (
            <div className="hint">Карта недоступна. Работает список АЗС.</div>
          )}
          {notice && (
            <div className="notice" role="status">
              {notice}
              <button
                className="icon"
                aria-label="Скрыть"
                onClick={() => notify("")}
              >
                <X />
              </button>
            </div>
          )}
          {(!p || listOpen || state !== "ready") && (
            <div className="summary" aria-live="polite">
              <div>
                <strong>{statusText}</strong>
                <small>
                  {city.count} АЗС ·{" "}
                  {direct > 0 ? "свежие данные от " + direct + " АЗС · " : ""}
                  каталог от {city.date.split("-").reverse().join(".")}
                </small>
              </div>
              {state === "offline" ? (
                <button
                  className="icon"
                  aria-label="Повторить"
                  onClick={() => void refresh()}
                >
                  <RefreshCw />
                </button>
              ) : (
                <button
                  aria-label="Моё местоположение"
                  className="icon"
                  onClick={gps}
                >
                  <LocateFixed />
                </button>
              )}
            </div>
          )}
          {(!p || listOpen) && (
            <>
              {notesFailed && (
                <small>Внешние отметки временно недоступны</small>
              )}
              {visible.some(
                (s) => s.status === "UNKNOWN" && notes.has(s.id),
              ) && (
                <div className="noteBy">
                  <a
                    href="https://gde-benzin.ru/"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Где бензин
                  </a>{" "}
                  · без подтверждения АЗС
                  {!listOpen && (
                    <button className="link" onClick={() => showList(true)}>
                      Показать список
                    </button>
                  )}
                </div>
              )}
              <Sources city={city} fuel={fuel} />
            </>
          )}
          {!listOpen && details}
          {!listOpen && !p && activeFilter && matches.length === 0 && (
            <button className="link" onClick={clear}>
              Показать все АЗС
            </button>
          )}
          {(!p || listOpen) && (
            <div className="results">
              {matches.slice(0, listOpen ? pageSize : 12).map((s) => (
                <button
                  className="station"
                  onClick={() => choose(s.id)}
                  key={s.id}
                >
                  <span className="tile">
                    <Fuel />
                  </span>
                  <div>
                    <strong>{s.name}</strong>
                    <span className="address">{s.address}</span>
                    {fuel && !(s.status === "UNKNOWN" && notes.has(s.id)) && (
                      <StatusLine p={s} city={city} />
                    )}
                    {s.status === "UNKNOWN" && (
                      <Note city={city} note={notes.get(s.id)} />
                    )}
                  </div>
                  {user && (
                    <small>
                      {distance(user, s.point).toFixed(1)} км по прямой
                    </small>
                  )}
                </button>
              ))}
              {!matches.length && state === "ready" && (
                <div className="empty">
                  По вашему запросу АЗС не найдены.
                  <button className="link" onClick={clear}>
                    Показать все
                  </button>
                </div>
              )}
              {listOpen && matches.length > pageSize && (
                <button
                  className="link"
                  onClick={() => setPageSize((n) => n + 32)}
                >
                  Показать ещё · {matches.length - pageSize}
                </button>
              )}
              {matches.length > 12 && !listOpen && (
                <button className="link" onClick={() => showList(true)}>
                  Все АЗС ({matches.length})
                </button>
              )}
            </div>
          )}
          <footer>
            {city.country === "Россия" ? (
              <a href="https://www.openstreetmap.org/copyright">
                © OpenStreetMap contributors
              </a>
            ) : (
              city.source
            )}{" "}
            · {liveFuel?.name || "Все АЗС"}
          </footer>
        </div>
      </section>
      <div className="mapHost" data-list={listOpen}>
        {!failed && (
          <Suspense>
            <MapView
              dark={dark}
              center={city.center}
              places={matches}
              selected={p?.id}
              onSelect={choose}
              onPoint={place}
              onArea={area}
              onFailure={() => fail(true)}
              user={user}
              accuracy={accuracy}
              focus={focus}
              pick={pick}
              route={route}
            />
          </Suspense>
        )}
        {!failed && (
          <>
            <div className="floating">
              <button aria-label="Найти рядом" className="icon" onClick={gps}>
                <LocateFixed />
              </button>
              <button
                className="icon"
                aria-pressed={pick}
                aria-label="Указать точку"
                onClick={() => picking(!pick)}
              >
                <MapPinPlus />
              </button>
            </div>
            {(pick || bounds || box) && (
              <button
                className="previewTag"
                onClick={() => {
                  if (pick) picking(false);
                  else {
                    setBox(box ? undefined : bounds);
                    area(undefined);
                  }
                }}
              >
                {pick
                  ? "Укажите точку · Отмена"
                  : box
                    ? "Весь город"
                    : "Искать здесь"}
              </button>
            )}
          </>
        )}
      </div>
    </>
  );
}
