import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Ban,
  Check,
  ChevronRight,
  CircleMinus,
  Clock3,
  Fuel,
  History,
  KeyRound,
  ListChecks,
  LogOut,
  Radar,
  RefreshCw,
  ShieldCheck,
  Signal,
  X,
} from "lucide-react";
import {
  labels,
  type City,
  type Outcome,
  type SourceKind,
  type SourceNetwork,
  type Station,
  type Status,
} from "../../packages/contracts/index.ts";
import "./office.css";

type Role = "admin" | "operator";
type OperatorData = {
  cities: City[];
  ttl: number;
  items: { metadata: Station; city: string }[];
  history: {
    station: string;
    fuel: string;
    observed: string;
    expires: string;
    body: { status: Status };
  }[];
};
type Report = {
  id: string;
  station: string;
  fuel: string;
  body: { outcome: Outcome };
  observed: string;
  decision: "accepted" | "review" | "removed" | "withdrawn";
};
type AdminData = {
  cities: City[];
  sources: {
    id: SourceKind | SourceNetwork;
    enabled: boolean;
    latest: string | null;
    events: number;
  }[];
  reports: Report[];
  audit: {
    actor: string;
    action: string;
    target: string;
    reason: string;
    created: string;
  }[];
  quarantine: { source: string; reason: string; created: string }[];
};
type Submission = {
  url: string;
  body: object;
  title: string;
};
type Save = (submissions: Submission[]) => Promise<boolean>;
const sourceNames = {
  api: "API партнёра",
  atan: "АТАН",
  tes: "ТЭС",
  operator: "Сотрудники АЗС",
  driver: "Водители",
};
const reportNames = {
  success: "Заправился",
  empty: "Нет топлива",
  suspended: "Отказ в продаже",
  closed: "АЗС закрыта",
  other: "Иная причина",
  unchecked: "Не проверял",
};
const reviewNames = {
  review: "На проверке",
  accepted: "Учтён",
  removed: "Исключён",
  withdrawn: "Отозван",
};
const auditNames: Record<string, string> = {
  accepted: "Учтён отчёт",
  removed: "Исключён отчёт",
  disable: "Отключён источник",
  enable: "Включён источник",
  confirm: "Изменён статус",
};
const updates = [
  ["AVAILABLE", "Есть", Check],
  ["LOW_STOCK", "Мало", CircleMinus],
  ["OUT_OF_STOCK", "Нет топлива", X],
  ["SALE_SUSPENDED", "Продажа остановлена", Ban],
] as const;
const formatTime = (iso: string) =>
  new Date(iso).toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

class OfficeError extends Error {
  constructor(public status: number) {
    const messages: Record<number, string> = {
      400: "Проверьте значения полей.",
      401: "Проверьте ключ и права доступа.",
      403: "У вас нет доступа к этой станции.",
      404: "Запись уже недоступна. Обновите список.",
      409: "Источник отключён. Свяжитесь с администратором.",
      429: "Слишком много запросов. Повторите через минуту.",
    };
    super(
      messages[status] ?? "Сервис временно недоступен. Проверьте соединение.",
    );
  }
}

async function request(path: string, token: string, body?: object) {
  const response = await fetch("/api/v1/" + path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: "Bearer " + token,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new OfficeError(response.status);
  return response.json();
}

function Operator({ data, save }: { data: OperatorData; save: Save }) {
  const [selected, setSelected] = useState(
    data.items.length === 1 ? data.items[0].metadata.id : "",
  );
  const item = data.items.find((entry) => entry.metadata.id === selected);
  const city = data.cities.find((entry) => entry.id === item?.city);
  if (!data.items.length)
    return (
      <p>
        Пока нет закреплённых за вами АЗС. Попросите администратора проверить
        доступ.
      </p>
    );
  return (
    <>
      <section>
        <h2>
          <Fuel /> Ваша АЗС
        </h2>
        <label>
          Станция
          <select
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="">Выберите АЗС</option>
            {data.items.map(({ metadata: station }) => (
              <option key={station.id} value={station.id}>
                {station.name} · {station.address}
              </option>
            ))}
          </select>
        </label>
        {item && city && (
          <>
            <p>
              {city.name}, {item.metadata.address}
            </p>
            <Confirmation
              key={selected}
              city={city}
              station={selected}
              save={save}
              ttl={data.ttl}
            />
          </>
        )}
      </section>
      {item && city && (
        <section>
          <h2>
            <History /> Ваши сообщения
          </h2>
          <p>
            История отправки по этой АЗС. Срок указан по местному времени
            устройства.
          </p>
          {data.history
            .filter((entry) => entry.station === selected)
            .map((entry, index) => (
              <article key={index}>
                <strong>
                  {city.fuels.find((f) => f.id === entry.fuel)?.name} ·{" "}
                  {labels[entry.body.status]}
                </strong>
                <small>
                  Передано {formatTime(entry.observed)} · срок до{" "}
                  {formatTime(entry.expires)}
                </small>
              </article>
            ))}
          {!data.history.some((e) => e.station === selected) && (
            <p>В последних 25 обновлениях записей по этой АЗС нет.</p>
          )}
        </section>
      )}
    </>
  );
}

function Confirmation({
  city,
  station,
  ttl,
  save,
}: {
  city: City;
  station: string;
  ttl: number;
  save: Save;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const action = (event.nativeEvent as SubmitEvent).submitter;
    if (!(action instanceof HTMLButtonElement) || !selected.length) return;
    const values = new FormData(form);
    const price = Number(values.get("price"));
    const queue = Number(values.get("queue"));
    const limit = Number(values.get("limit"));
    const corporate = values.has("corporate");
    const payment = String(values.get("payment") || "").trim();
    const restrictions =
      limit || corporate || payment
        ? {
            max_liters: limit || undefined,
            corporate_only: corporate || undefined,
            payment: payment || undefined,
          }
        : undefined;
    const saved = await save(
      city.fuels
        .filter((f) => selected.includes(f.id))
        .map((f) => ({
          title: f.name,
          url: "operator/status",
          body: {
            station_id: station,
            fuel_id: f.id,
            status: action.value,
            restrictions,
            price_minor:
              price && selected.length === 1
                ? Math.round(price * 100)
                : undefined,
            queue_minutes: queue || undefined,
          },
        })),
    );
    if (saved) {
      form.reset();
      setSelected([]);
    }
  }
  return (
    <form
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement)
          event.preventDefault();
      }}
    >
      <fieldset>
        <legend>Топливо</legend>
        <div className="office-fuels">
          {city.fuels.map((f) => (
            <button
              type="button"
              aria-pressed={selected.includes(f.id)}
              key={f.id}
              onClick={() =>
                setSelected(
                  selected.includes(f.id)
                    ? selected.filter((id) => id !== f.id)
                    : [...selected, f.id],
                )
              }
            >
              {f.name}
            </button>
          ))}
        </div>
      </fieldset>
      <details>
        <summary>Цена, очередь и ограничения</summary>
        {selected.length === 1 ? (
          <label>
            Цена за литр, {city.currency}
            <input
              name="price"
              type="number"
              step="0.01"
              min="0.01"
              max="9999.99"
              inputMode="decimal"
            />
          </label>
        ) : (
          <p>Чтобы указать цену, выберите один вид топлива.</p>
        )}
        <label>
          Ожидание, мин
          <input
            name="queue"
            type="number"
            inputMode="numeric"
            min="1"
            max="180"
          />
        </label>
        <label>
          Лимит, л
          <input
            name="limit"
            type="number"
            inputMode="numeric"
            min="1"
            max="9999"
          />
        </label>
        <label>
          Ограничение по оплате
          <input
            name="payment"
            maxLength={50}
            placeholder="Например, только наличные"
          />
        </label>
        <label className="office-check">
          <input name="corporate" type="checkbox" /> Только для организаций
        </label>
        <p>
          При ограничениях АЗС исключается из рекомендаций для обычных
          водителей.
        </p>
      </details>
      <p>
        Подтверждайте только проверенные данные. Нажатие сразу отправит статус
        для выбранного топлива на {ttl / 60000} мин.
      </p>
      <div className="office-actions">
        {updates.map(([value, name, Icon]) => (
          <button
            key={value}
            type="submit"
            className={value === "AVAILABLE" ? "office-primary" : ""}
            value={value}
            disabled={!selected.length}
          >
            <Icon />
            {name}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="office-danger"
        onClick={async (event) => {
          if (
            !window.confirm(
              "Подтверждаете закрытие всей АЗС для всех видов топлива?",
            )
          )
            return;
          const form = event.currentTarget.form;
          const saved = await save([
            {
              url: "operator/status",
              title: "АЗС закрыта",
              body: {
                station_id: station,
                fuel_id: city.fuels[0].id,
                status: "CLOSED",
              },
            },
          ]);
          if (saved) {
            form?.reset();
            setSelected([]);
          }
        }}
      >
        <Ban /> Закрыть всю АЗС
      </button>
    </form>
  );
}

function Decision({
  action,
  explanation,
  commit,
}: {
  action: string;
  explanation?: string;
  commit: (reason: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)}>
        {action}
      </button>
    );
  return (
    <form
      className="office-decision"
      onSubmit={async (event) => {
        event.preventDefault();
        const reason = String(
          new FormData(event.currentTarget).get("reason") || "",
        ).trim();
        if (await commit(reason)) setOpen(false);
      }}
    >
      {explanation && <p>{explanation}</p>}
      <label>
        Основание решения
        <input
          name="reason"
          minLength={3}
          maxLength={200}
          required
          pattern=".*\S.*\S.*\S.*"
        />
      </label>
      <div className="office-row">
        <button type="submit" className="office-primary">
          {action}
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Отмена
        </button>
      </div>
    </form>
  );
}

function Admin({ data, save }: { data: AdminData; save: Save }) {
  const pending = data.reports.filter(
    (entry) =>
      entry.decision === "review" && entry.body.outcome !== "unchecked",
  );
  function renderReport(entry: Report) {
    const change = (decision: "accepted" | "removed", reason: string) =>
      save([
        {
          url: "admin/reports",
          title: "Отчёт №" + entry.id,
          body: { id: entry.id, decision, reason },
        },
      ]);
    return (
      <article key={entry.id}>
        <strong>
          {reportNames[entry.body.outcome]} · {entry.station} · {entry.fuel}
        </strong>
        <small>
          №{entry.id} · {formatTime(entry.observed)} ·{" "}
          {entry.body.outcome === "unchecked"
            ? "Без оценки"
            : reviewNames[entry.decision]}
        </small>
        {entry.decision !== "withdrawn" &&
          entry.body.outcome !== "unchecked" && (
            <div className="office-row">
              {entry.decision !== "accepted" && (
                <Decision
                  action="Учесть"
                  commit={(reason) => change("accepted", reason)}
                />
              )}
              {entry.decision !== "removed" && (
                <Decision
                  action="Исключить"
                  commit={(reason) => change("removed", reason)}
                />
              )}
            </div>
          )}
      </article>
    );
  }
  return (
    <>
      <section>
        <h2>
          <ListChecks /> Проверка отчётов
        </h2>
        {pending.length ? (
          pending.map(renderReport)
        ) : (
          <p>Среди последних 100 отчётов нет ожидающих проверки.</p>
        )}
        {data.reports.length > pending.length && (
          <details>
            <summary>Другие отчёты</summary>
            {data.reports.filter((e) => !pending.includes(e)).map(renderReport)}
          </details>
        )}
      </section>
      <section>
        <h2>
          <Signal /> Источники данных
        </h2>
        {data.sources.map((source) => (
          <article key={source.id + source.enabled}>
            <strong>
              {sourceNames[source.id]} ·{" "}
              {source.enabled ? "Приём разрешён" : "Приём отключён"}
            </strong>
            <small>
              {source.latest
                ? "Последнее наблюдение " + formatTime(source.latest)
                : "Пока нет наблюдений"}{" "}
              · Событий {source.events}
            </small>
            <Decision
              action={source.enabled ? "Отключить" : "Включить"}
              explanation={
                source.enabled
                  ? "Все текущие данные источника утратят силу."
                  : "Потребуются свежие наблюдения."
              }
              commit={(reason) =>
                save([
                  {
                    url: "admin/sources",
                    title: sourceNames[source.id],
                    body: {
                      source: source.id,
                      enabled: !source.enabled,
                      reason,
                    },
                  },
                ])
              }
            />
          </article>
        ))}
      </section>
      <section>
        <h2>
          <History /> Контроль изменений
        </h2>
        <details>
          <summary>Карантин</summary>
          {!data.quarantine.length && <p>Отклонённых событий нет.</p>}
          {data.quarantine.map((entry, i) => (
            <article key={i}>
              {entry.source} ·{" "}
              {entry.reason === "UNMAPPED"
                ? "Неизвестная станция"
                : entry.reason}
              <small>{formatTime(entry.created)}</small>
            </article>
          ))}
        </details>
        <details>
          <summary>Журнал действий</summary>
          {!data.audit.length && <p>Журнал пуст.</p>}
          {data.audit.map((entry, i) => (
            <article key={i}>
              <strong>
                {auditNames[entry.action] ?? entry.action} · {entry.target}
              </strong>
              <p>{entry.reason}</p>
              <small>
                {entry.actor} · {formatTime(entry.created)}
              </small>
            </article>
          ))}
        </details>
        <details>
          <summary>Каталог АЗС</summary>
          {data.cities.map((city) => (
            <article key={city.id}>
              {city.region}, {city.name} · {city.count} АЗС
              <small>
                {city.source} · {city.date}
              </small>
            </article>
          ))}
        </details>
      </section>
    </>
  );
}

export default function Office({ role }: { role: Role }) {
  const title = role === "admin" ? "Управление сервисом" : "Кабинет АЗС";
  const token = useRef("");
  const [view, setView] = useState<AdminData | OperatorData>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [sync, setSync] = useState("");
  const [demo, setDemo] = useState<boolean>();
  useEffect(() => {
    document.title = title + " · FuelRadar";
    fetch("/api/v1/cities", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (typeof data.demo === "boolean") setDemo(data.demo);
      })
      .catch(() =>
        setError(
          "Не удалось проверить режим сервиса. Войдите для повторной проверки.",
        ),
      );
  }, [title]);
  function signOut() {
    token.current = "";
    setView(undefined);
    setSync("");
    setError("");
    setMessage("");
  }
  async function refresh() {
    const data = await request(
      role === "operator" ? "operator/stations" : "admin/overview",
      token.current,
    );
    setDemo(data.cities.some((city: City) => city.id.startsWith("demo-")));
    setView(data);
    setSync(new Date().toLocaleTimeString("ru-RU"));
  }
  async function send(submissions: Submission[]) {
    if (busy) return false;
    setBusy(true);
    setError("");
    setMessage("");
    const accepted: string[] = [];
    try {
      for (const entry of submissions) {
        await request(entry.url, token.current, entry.body);
        accepted.push(entry.title);
      }
      if (accepted.length) setMessage("Сохранено — " + accepted.join(", "));
      await refresh();
      return true;
    } catch (error) {
      if (error instanceof OfficeError && error.status === 401) signOut();
      if (accepted.length) setMessage("Сохранено — " + accepted.join(", "));
      const prefix =
        accepted.length === submissions.length && accepted.length
          ? "Обновите список. "
          : "";
      setError(
        prefix +
          (error instanceof OfficeError
            ? error.message
            : "Проверьте соединение и обновите список."),
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="office">
      <div className="office-layout">
        {demo && (
          <strong className="office-demo">
            Демо — не используйте для поездок
          </strong>
        )}
        <header>
          <a href="/">
            <ArrowLeft />
            <Radar /> FuelRadar
          </a>
          {view && (
            <button type="button" disabled={busy} onClick={signOut}>
              <LogOut /> Выйти
            </button>
          )}
        </header>
        <h1>{title}</h1>
        {view && (
          <div className="office-toolbar">
            <span>
              <Clock3 /> Обновлено в {sync}
            </span>
            <button
              type="button"
              aria-label="Обновить данные"
              disabled={busy}
              onClick={() => void send([])}
            >
              <RefreshCw />
            </button>
          </div>
        )}
        <div className="office-feedback">
          {error && <div role="alert">{error}</div>}
          <div role="status">{busy ? "Проверяем данные…" : message}</div>
        </div>
        <fieldset disabled={busy}>
          {!view ? (
            <section>
              <h2>
                <ShieldCheck /> Доступ по ключу
              </h2>
              <form
                autoComplete="off"
                onSubmit={(event) => {
                  event.preventDefault();
                  token.current = String(
                    new FormData(event.currentTarget).get("access"),
                  ).trim();
                  event.currentTarget.reset();
                  void send([]);
                }}
              >
                <label>
                  Ключ {role === "admin" ? "администратора" : "оператора"}
                  <input
                    name="access"
                    type="password"
                    autoComplete="off"
                    required
                    autoCapitalize="off"
                    spellCheck={false}
                  />
                </label>
                <p>
                  <KeyRound /> Ключ хранится в памяти вкладки до выхода или
                  перезагрузки.
                </p>
                <button type="submit" className="office-primary">
                  Войти <ChevronRight />
                </button>
              </form>
            </section>
          ) : "items" in view ? (
            <Operator data={view} save={send} />
          ) : (
            <Admin data={view} save={send} />
          )}
        </fieldset>
      </div>
    </main>
  );
}
