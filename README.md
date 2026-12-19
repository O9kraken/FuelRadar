# FuelRadar

Мобильный каталог АЗС. Водитель выбирает регион, город и вид топлива. Список работает без геолокации и без карты. Предусмотрены поиск, избранное, переход в навигатор и сообщения водителей.

**Статус проекта — бета-версия каталога.** По умолчанию продажи неизвестны. Зелёная отметка требует свежего подтверждения по конкретной АЗС и марке от подключённого оператора. Цена, адрес и отдельный отзыв не подтверждают наличие. Открытая сборка не содержит учётных данных поставщиков.

## Локальный запуск

Нужны Node.js 24.15+ в ветке 24.x и npm. Без переменных подключения используется локальная база PGlite с PostGIS.

```sh
npm ci
npm run build
npm start
```

[Открыть каталог](http://127.0.0.1:4173). Для отдельного демонстрационного стенда запустите `npm run demo` и откройте [демо](http://127.0.0.1:4174). Демонстрационные станции вымышлены.

## Проверка

```sh
npm run check
npx playwright install chromium webkit firefox
npm run e2e
```

[Описание API](docs/openapi.json) · [Миграции](infra/) · [Тесты](tests/)

## Данные

- Каталоги на основе [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) в data/ru.json и других региональных файлах OSM обработаны FuelRadar и распространяются на условиях [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Дата каждого среза указана в поле date. Сохранены идентификаторы и доступны скрипты преобразования.
- Отдельный data/fr.json получен из [DGCCRF](https://data.economie.gouv.fr/explore/assets/prix-des-carburants-en-france-flux-instantane-v2/) 16.12.2026 с проверкой границ IGN. [Licence Ouverte v2.0](https://www.data.gouv.fr/pages/legal/licences/etalab-2-0).
- Карта использует [OpenFreeMap](https://openfreemap.org/), © OpenMapTiles и © OpenStreetMap contributors. Данные карт не участвуют в подтверждении продажи.
