# ponlink

[![CI](https://github.com/usangg/ponlink/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/usangg/ponlink/actions/workflows/ci.yml)

Мини-мониторинг линков и аплинков PON-сети: вводишь IP и SNMP-community, выбираешь интерфейсы — получаешь живой трафик, загрузку, графики и карту линков.

![Скриншот дашборда ponlink](docs/screenshot.png)

Писал под себя: OLT и шасси на сети удобно держать в одном месте, не разворачивая Zabbix ради пары аплинков. Работает с обычным `IF-MIB`, ничего на устройстве ставить не нужно — только read-only SNMP.

## Что умеет

- **Живой трафик** по каждому выбранному интерфейсу: `in/out` в бит/с, загрузка от скорости порта.
- **Карта линков**: устройства стягиваются к ядру, толщина/анимация потока зависит от загрузки.
- **История в памяти** — спарклайны по каждому линку, без базы данных.
- **SNMP v1/v2c**, приоритет 64-битным `ifHCInOctets`/`ifHCOutOctets`, корректная обработка 32-битного wrap и сброса счётчиков.
- **Демо-режим** — синтетические OLT и шасси, чтобы посмотреть UI без сетевого доступа.
- **SSE** — браузер получает обновления сразу после опроса, без поллинга страницы.
- Тёмный интерфейс, никаких внешних CDN и телеметрии.

## Быстрый старт

Нужен Node.js 20+ (проверял на 24).

```bash
git clone https://github.com/usangg/ponlink.git
cd ponlink
npm install

# посмотреть UI без реального SNMP
npm run demo
# → http://localhost:8080
```

Боевой режим:

```bash
cp .env.example .env
# отредактируй .env: PORT, DATA_DIR, PONLINK_PASSWORD
npm start
```

Открываешь `http://localhost:8080`, жмёшь **«+ устройство»**, вводишь:

| Поле | Пример | Комментарий |
| --- | --- | --- |
| IP / host | `10.10.0.11` | IP или DNS-имя OLT/шасси |
| SNMP community | `public` | лучше отдельный read-only community |
| Порт | `161` | обычно 161 |
| Версия | `2c` | v1 тоже поддерживается |
| Интервал | `10` | от 5 до 300 секунд |

Дальше **«Проверить и выбрать интерфейсы»** — ponlink прочитает `ifDescr`/`ifAlias`/`ifHighSpeed`/`ifOperStatus`, покажет список и отметит рекомендованные (аплинки, PON, LAG). Выбираешь порты и добавляешь устройство.

## Демо-режим

```bash
DEMO=1 npm start          # Linux/macOS
$env:DEMO='1'; npm start  # PowerShell
```

В демо поднимаются три устройства и девять линков, один PON-порт намеренно лежит. Реальный SNMP не опрашивается, конфиг на диск не пишется.

## Конфигурация

Все настройки — через переменные окружения или `.env` (существующие переменные окружения имеют приоритет).

| Переменная | По умолчанию | Что делает |
| --- | --- | --- |
| `PORT` | `8080` | HTTP-порт |
| `HOST` | `0.0.0.0` | адрес прослушивания |
| `DATA_DIR` | `./data` | где лежит `devices.json` |
| `DEMO` | `0` | `1` — синтетические данные вместо SNMP |
| `HISTORY_POINTS` | `120` | точек истории на линк в памяти (20–600) |
| `SNMP_TIMEOUT_MS` | `2500` | таймаут одного SNMP-запроса |
| `PONLINK_USER` | `admin` | логин basic auth |
| `PONLINK_PASSWORD` | — | если задан, весь UI и API закрываются basic auth |

## Docker

```bash
docker compose up -d --build
# → http://localhost:8080
```

Конфиг устройств хранится в named volume `ponlink-data`. Пароль можно передать так:

```bash
PONLINK_PASSWORD='...' docker compose up -d
```

Или без compose:

```bash
docker build -t ponlink .
docker run -d -p 8080:8080 -v ponlink-data:/app/data \
  -e PONLINK_PASSWORD='...' --name ponlink ponlink
```

## Как это работает

```
браузер ──HTTP/SSE──> Express ──> Poller ──SNMP GET──> OLT / шасси
   ▲                     │           │
   └── snapshot ─────────┘           └── история в памяти (ring buffer)
```

- `src/snmp.js` — read-only адаптер: `sysName`/`sysDescr`/`sysUpTime`, обход таблицы интерфейсов, затем точечные `GET` по выбранным `ifIndex`.
- `src/poller.js` — свой таймер на устройство, расчёт бит/с по дельте счётчиков, история и ошибки.
- `src/rates.js` — математика счётчиков: 64-битные HC-счётчики, wrap 32-битных, защита от отрицательных скачков после ребута.
- `src/store.js` — валидация и атомарная запись `devices.json` (tmp + rename, режим `0600`).
- `src/app.js` — REST, SSE, basic auth, security-заголовки, статика.
- `public/` — ванильный HTML/CSS/JS, без сборки и зависимостей.

### API

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/healthz` | health-check (доступен без авторизации) |
| `GET` | `/api/state` | текущий снимок всех устройств и линков |
| `GET` | `/api/events` | SSE-поток снимков |
| `POST` | `/api/probe` | прочитать интерфейсы по IP + community |
| `POST` | `/api/devices` | добавить устройство с выбранными `ifIndexes` |
| `PATCH` | `/api/devices/:id` | переименовать / сменить интервал |
| `DELETE` | `/api/devices/:id` | убрать устройство |
| `POST` | `/api/devices/:id/poll` | опросить вне расписания |

## Безопасность

- **Community хранится в открытом виде** в `data/devices.json`. Это осознанный компромисс мини-проекта: выдавай устройствам отдельный **read-only** community и не переиспользуй основной.
- Basic auth — только при заданном `PONLINK_PASSWORD`. Для публичного интернета ставь ponlink за reverse proxy с TLS (Caddy, nginx) и не открывай SNMP-порты наружу.
- Сервер слушает `0.0.0.0` по умолчанию — в домашней сети это нормально, в офисе ограничь `HOST` или firewall'ом.
- `DATA_DIR` должен быть доступен только пользователю сервиса: файл создаётся с правами `0600`.

## Ограничения

- История живёт в памяти и теряется при рестарте; для долгого хранения нужен Prometheus/InfluxDB.
- Нет алертов и уведомлений — только визуальный контроль.
- SNMP v3 (auth/priv) пока не поддерживается.
- Скорость порта берётся из `ifHighSpeed`/`ifSpeed`; на некоторых железках `ifSpeed` врёт для LAG — тогда загрузка будет приблизительной.
- Опрос последовательный на устройство: десятки устройств на одном инстансе лучше не вешать.

## Разработка

```bash
npm test          # node:test — rates, store, poller, HTTP API
npm run demo      # UI на синтетике
npm run dev       # watch-режим
```

CI (`.github/workflows/ci.yml`) гоняет тесты на Node 20/22/24 и smoke-тест демо-сервера.

## Структура

```
src/        backend (Express + net-snmp, ESM)
public/     дашборд без сборки
test/       node:test
docs/       скриншоты
```

Автор — [Данила](https://danila.bibibubuaboba.fun/).

Лицензия — [MIT](LICENSE).
