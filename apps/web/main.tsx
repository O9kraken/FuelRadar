import { createRoot } from "react-dom/client";
import { lazy, Suspense, useEffect, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  MapPin,
  MapPinned,
  LocateFixed,
  Search,
  Sun,
  Moon,
  X,
  Info,
  Globe2,
  ChevronDown,
  Building2,
} from "lucide-react";
import "@fontsource-variable/inter/wght.css";
import "./style.css";
import {
  distance,
  type City,
  type Point,
} from "../../packages/contracts/index.ts";
import { read, save, request, useStations, type Index } from "./data";
import { Explorer } from "./Explorer";

function OfflineMap({ onFailure }: { onFailure: () => void }) {
  useEffect(() => {
    onFailure();
  }, [onFailure]);
  return <></>;
}
export const MapView = lazy(async () => {
  try {
    return await import("./MapView");
  } catch {
    return { default: OfflineMap };
  }
});
const Office = lazy(() => import("./Office"));
function locate(): Promise<GeolocationPosition> {
  return new Promise(
    (ok, fail) =>
      navigator.geolocation?.getCurrentPosition(ok, fail, {
        timeout: 8500,
        maximumAge: 30000,
      }) ??
      (!navigator.geolocation && fail()),
  );
}
export { locate };
export function SearchBox({
  value,
  set,
  placeholder,
}: {
  value: string;
  set: (s: string) => void;
  placeholder: string;
}) {
  return (
    <label className="search">
      <Search size={20} />
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      {value && (
        <button aria-label="Очистить" onClick={() => set("")}>
          <X size={19} />
        </button>
      )}
    </label>
  );
}
export function Brand({
  dark,
  toggle,
  info,
}: {
  dark: boolean;
  toggle: () => void;
  info: () => void;
}) {
  return (
    <header>
      <div className="brand">
        <img width="36" height="36" src="/mark.svg" alt="" />
        Fuel<span>Radar</span>
      </div>
      <button className="icon" aria-label="О данных" onClick={info}>
        <Info />
      </button>
      <button
        className="icon"
        aria-label={dark ? "Светлая тема" : "Тёмная тема"}
        onClick={toggle}
      >
        {dark ? <Sun /> : <Moon />}
      </button>
    </header>
  );
}
function Picker({
  index,
  select,
  cancel,
  dark,
  current,
}: {
  index: Index;
  select: (c: City, station?: string) => void;
  cancel?: () => void;
  dark: boolean;
  current?: City;
}) {
  const cities = [...index.cities].sort(
    (a, b) =>
      a.country.localeCompare(b.country, "ru") ||
      a.region.localeCompare(b.region, "ru") ||
      a.name.localeCompare(b.name, "ru"),
  );
  const [region, pick] = useState("");
  const [query, search] = useState("");
  const [notice, setNotice] = useState("");
  const [failed, fail] = useState(false);
  const [manual, setManual] = useState<City>();
  const normalized = query.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
  const includes = (s: string) =>
    s.toLowerCase().replaceAll("ё", "е").includes(normalized);
  const regions = [...new Set(cities.map((c) => c.region))].filter(
    (r) =>
      includes(r) || cities.some((c) => c.region === r && includes(c.name)),
  );
  const choices = cities.filter((c) => c.region === region && includes(c.name));
  const candidates = region
    ? choices
    : cities.filter((c) => regions.includes(c.region));
  const result =
    candidates.find((c) => c.id === manual?.id && includes(c.name)) ||
    candidates.find(
      (c) => includes(c.name) && (normalized || c.id === current?.id),
    ) ||
    candidates[0];
  const preview = result || current || cities[0];
  const { items } = useStations(preview, "");
  async function nearest() {
    setNotice("Ищем ближайший город…");
    try {
      const { coords } = await locate();
      const here: Point = [coords.longitude, coords.latitude];
      cities.sort(
        (a, b) => distance(a.center, here) - distance(b.center, here),
      );
      const city = cities[0];
      if (distance(city.center, here) > 65) {
        setNotice(
          "Поблизости пока нет городов в каталоге. Выберите регион вручную.",
        );
        return;
      }
      setManual(city);
      pick(city.region);
      search(city.name);
      setNotice("Ближайший город по данным устройства. Подтвердите выбор.");
    } catch {
      setNotice("Геолокация недоступна. Выберите регион вручную.");
    }
  }
  function back() {
    pick("");
    search("");
    setManual(undefined);
    setNotice("");
  }
  return (
    <>
      <section className="panel chooser">
        <div className="chooserHead">
          <div className="heading">
            {region && (
              <button
                className="icon"
                aria-label="Назад к регионам"
                onClick={back}
              >
                <ArrowLeft />
              </button>
            )}
            <h1>{region ? "Выберите город" : "Выберите регион"}</h1>
            {cancel && (
              <button aria-label="Закрыть" className="icon" onClick={cancel}>
                <X />
              </button>
            )}
          </div>
          {region && (
            <button className="region" onClick={back}>
              <MapPin size={17} />
              {region}
              <ChevronDown size={16} />
            </button>
          )}
          <SearchBox
            value={query}
            set={search}
            placeholder={region ? "Поиск города" : "Поиск региона или города"}
          />
          {!region && (
            <button className="geoLink" onClick={nearest}>
              <LocateFixed size={20} />
              Определить моё местоположение
            </button>
          )}
          {notice && <p role="status">{notice}</p>}
        </div>
        <div className="regions">
          {region
            ? choices.map((c) => (
                <button
                  className="regionRow"
                  key={c.id}
                  onClick={() => select(c)}
                >
                  <span className="tile">
                    <Building2 />
                  </span>
                  <strong>{c.name}</strong>
                  <small>{c.count} АЗС</small>
                  <ChevronRight />
                </button>
              ))
            : [...new Set(cities.map((c) => c.country))].map((country) => {
                const list = regions.filter((r) =>
                  cities.some((c) => c.country === country && c.region === r),
                );
                return list.length ? (
                  <div key={country}>
                    <h2 className="country">{country}</h2>
                    {list.map((r) => {
                      const entries = cities.filter(
                        (c) => c.country === country && c.region === r,
                      );
                      const matching = entries.filter((c) => includes(c.name));
                      return (
                        <button
                          key={r}
                          className="regionRow"
                          onClick={() => {
                            pick(r);
                            search(normalized && matching.length ? query : "");
                            setNotice("");
                            setManual(matching[0] || entries[0]);
                          }}
                        >
                          <span className="tile">
                            <MapPinned />
                          </span>
                          <strong>
                            {r}
                            {normalized && matching.length > 0 && (
                              <small>
                                {matching.slice(0, 3).map((c) => c.name).join(", ")}
                                {matching.length > 3 && " и ещё " + (matching.length - 3)}
                              </small>
                            )}
                          </strong>
                          <small>
                            {entries.length}{" "}
                            {r === "Крым"
                              ? "территорий"
                              : entries.length === 1
                              ? "город"
                              : entries.length < 5
                                ? "города"
                                : "городов"}
                          </small>
                          <ChevronRight />
                        </button>
                      );
                    })}
                  </div>
                ) : null;
              })}
          {(region ? !choices.length : !regions.length) && (
            <div className="empty">
              В каталоге пока нет такого{" "}
              {region ? "города" : "региона или города"}.
            </div>
          )}
        </div>
      </section>
      <div className="mapHost preview">
        {!failed && result && (
          <Suspense>
            <MapView
              dark={dark}
              center={preview.center}
              places={items}
              pick={false}
              onPoint={() => {}}
              onArea={() => {}}
              onFailure={() => fail(true)}
              onSelect={(id) => {
                if (items.some((p) => p.id === id)) select(preview, id);
              }}
            />
          </Suspense>
        )}
        {result && (
          <button className="previewTag" onClick={() => select(preview)}>
            <MapPin size={18} />
            {preview.name}
            <span>{preview.count} АЗС</span>
            <ChevronRight size={17} />
          </button>
        )}
        {failed && (
          <p className="mapFail">
            <Globe2 />
            Карта недоступна. Выберите город для просмотра списка.
          </p>
        )}
      </div>
    </>
  );
}
function App() {
  const [index, setIndex] = useState<Index | null>(() => read("index", null));
  const [error, setError] = useState(false);
  const [cityId, setCity] = useState(
    () => new URLSearchParams(location.search).get("city") || read("city", ""),
  );
  const [choosing, choose] = useState(false);
  const [info, setInfo] = useState(false);
  const [dark, setDark] = useState(() =>
    read("dark", matchMedia("(prefers-color-scheme: dark)").matches),
  );
  const [attempt, retry] = useState(0);
  const city = index?.cities.find((c) => c.id === cityId);
  useEffect(() => {
    let valid = true;
    setError(false);
    request<Index>("/cities")
      .then((data) => {
        if (valid) {
          setIndex(data);
          save("index", data);
        }
      })
      .catch(() => {
        if (valid) setError(true);
      });
    return () => {
      valid = false;
    };
  }, [attempt]);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    save("dark", dark);
  }, [dark]);
  function select(c: City, station?: string) {
    history.replaceState(
      null,
      "",
      station ? "/?city=" + c.id + "&station=" + station : location.pathname,
    );
    save("city", c.id);
    setCity(c.id);
    choose(false);
  }
  return (
    <main className={index?.demo ? "demo" : ""}>
      {index?.demo && (
        <div className="demoBar">Демо — не используйте для поездок</div>
      )}
      <Brand
        dark={dark}
        toggle={() => setDark(!dark)}
        info={() => setInfo(true)}
      />
      {!index ? (
        <section className="panel loading">
          <MapPinned />
          <h1>{error ? "Каталог недоступен" : "Загружаем регионы…"}</h1>
          {error && (
            <button className="primary" onClick={() => retry(attempt + 1)}>
              Повторить
            </button>
          )}
        </section>
      ) : city && !choosing ? (
        <Explorer
          key={city.id}
          city={city}
          index={index}
          change={() => choose(true)}
          dark={dark}
        />
      ) : (
        <Picker
          current={city}
          dark={dark}
          select={select}
          index={index}
          cancel={city ? () => choose(false) : undefined}
        />
      )}
      {info && (
        <dialog
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onClose={() => setInfo(false)}
        >
          <div className="heading">
            <h2>О данных</h2>
            <button
              aria-label="Закрыть"
              className="icon"
              onClick={() => setInfo(false)}
            >
              <X />
            </button>
          </div>
          <p>
            FuelRadar показывает известные АЗС. Подтверждение продажи действует
            ограниченное время. На момент приезда ситуация может измениться.
          </p>
          <p>
            Отметка водителя означает недавнюю покупку. Серый маркер означает,
            что наличие нужно уточнить.
          </p>
          <p>
            Каталог России —{" "}
            <a href="https://www.openstreetmap.org/copyright">
              © OpenStreetMap contributors
            </a>
            . Франция —{" "}
            <a href="https://data.economie.gouv.fr/explore/dataset/prix-des-carburants-en-france-flux-instantane-v2/">
              DGCCRF
            </a>{" "}
            и IGN. Карта — OpenFreeMap.
          </p>
          <p>
            Внешние отметки по марке топлива показывает{" "}
            <a
              href="https://gde-benzin.ru/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Где бензин
            </a>
            .{" "}
            <a
              href="https://www.youtube.com/@d_tylnyi"
              target="_blank"
              rel="noopener noreferrer"
            >
              Автор проекта — Дмитрий Тыльный
            </a>
            . Отметки могут быть собраны автоматически. Время указано по месту
            АЗС. Для этой проверки сервер передаёт границы выбранной территории
            без вашей геопозиции.
          </p>
          <p>
            Выбор города, избранное и вид топлива хранятся на устройстве. Для
            поиска рядом координаты обрабатываются в браузере. При открытии
            карты OpenFreeMap получает запросы тайлов области. Навигатор получит
            точку назначения после перехода.
          </p>
          <p>
            Отчёт включает случайный идентификатор, станцию, вид топлива,
            результат и время. Сообщайте о заправке после остановки.
          </p>
        </dialog>
      )}
    </main>
  );
}
const office = location.pathname.match(/^\/(admin|operator)\/?$/)?.[1] as
  "admin" | "operator" | undefined;
createRoot(document.getElementById("root")!).render(
  office ? (
    <Suspense fallback="Загрузка…">
      <Office role={office} />
    </Suspense>
  ) : (
    <App />
  ),
);
if (import.meta.env.PROD && "serviceWorker" in navigator && !office)
  navigator.serviceWorker.register("/sw.js").catch(() => {});
