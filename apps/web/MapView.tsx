import { useEffect, useRef, useState } from "react";
import type * as GeoJSON from "geojson";
import {
  LngLatBounds,
  Map as LibreMap,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleSpecification,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./map.css";
import {
  statuses,
  type Place,
  type Point,
  type Route,
  type Status,
} from "../../packages/contracts/index.ts";

setWorkerUrl(workerUrl);

type Props = {
  center: Point;
  places: Place[];
  selected?: string;
  user?: Point;
  accuracy?: number;
  route?: Route;
  onSelect: (id: string) => void;
  onPoint: (point: Point) => void;
  onFailure: () => void;
  onArea: (bbox: number[]) => void;
  pick: boolean;
  focus?: Point;
  dark: boolean;
};

const palette: Record<Status, [string, string]> = {
  AVAILABLE: ["#057647", "✓"],
  RECENTLY_REPORTED: ["#996000", "•"],
  LOW_STOCK: ["#B54C02", "!"],
  OUT_OF_STOCK: ["#BD3440", "×"],
  SALE_SUSPENDED: ["#7A46BA", "Ⅱ"],
  CLOSED: ["#323A4A", "×"],
  CONFLICTING: ["#9E5912", "!"],
  STALE: ["#606E83", "−"],
  UNKNOWN: ["#405878", ""],
  NOT_OFFERED: ["#65758A", "×"],
};

// One high-DPI sprite per status, shared by every feature in the GPU layer.
function pumpPin(status: Status) {
  const [ink, glyph] = palette[status];
  const canvas = document.createElement("canvas");
  canvas.width = 100;
  canvas.height = 112;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(2, 2);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const pin = new Path2D(
    "M25 49 C21 43 7 34 7 23 A18 18 0 1 1 43 23 C43 34 29 43 25 49 Z",
  );
  ctx.fillStyle = ink;
  ctx.shadowColor = "rgba(0,23,59,.36)";
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 4;
  ctx.fill(pin);
  ctx.shadowColor = "transparent";
  ctx.stroke(pin);
  ctx.lineWidth = 1.8;
  ctx.stroke(
    new Path2D(
      "M15 31 H29 M17 31 V16 Q17 14 19 14 H25 Q27 14 27 16 V31 M17 21 H27 M27 23 H29 Q31 23 31 25 V27 Q31 29 33 29 Q35 29 35 27 V20 L31 16 M35 20 H32 V18",
    ),
  );
  if (glyph) {
    ctx.beginPath();
    ctx.arc(39, 12, 8, 0, Math.PI * 2);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.font = "bold 13px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(glyph, 39, 12);
  }
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

const empty: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [],
};
const markerLayers = ["selected-pin", "fuel-pin", "fuel-cluster"];

function setupLayers(map: LibreMap) {
  for (const status of statuses)
    map.addImage(status, pumpPin(status), { pixelRatio: 2 });
  map.addSource("stations", {
    type: "geojson",
    data: empty,
    cluster: true,
    clusterRadius: 40,
    clusterMaxZoom: 15,
  });
  for (const id of ["selection", "driver", "trip"])
    map.addSource(id, { type: "geojson", data: empty });
  map.addLayer({
    id: "route-edge",
    source: "trip",
    type: "line",
    paint: { "line-color": "#fff", "line-width": 9 },
    layout: { "line-cap": "round", "line-join": "round" },
  });
  map.addLayer({
    id: "route-line",
    source: "trip",
    type: "line",
    paint: { "line-color": "#2360e8", "line-width": 5 },
    layout: { "line-cap": "round", "line-join": "round" },
  });
  map.addLayer({
    id: "user-accuracy",
    source: "driver",
    type: "circle",
    paint: {
      "circle-radius": [
        "interpolate",
        ["exponential", 2],
        ["zoom"],
        0,
        0,
        20,
        ["get", "radius"],
      ],
      "circle-color": "#2566F3",
      "circle-opacity": 0.11,
      "circle-stroke-width": 1,
      "circle-stroke-color": "#3470ee",
      "circle-stroke-opacity": 0.4,
    },
  });
  map.addLayer({
    id: "fuel-cluster",
    source: "stations",
    type: "circle",
    filter: ["has", "point_count"],
    paint: {
      "circle-color": "#1C395F",
      "circle-stroke-color": "white",
      "circle-stroke-width": 2.5,
      "circle-radius": ["step", ["get", "point_count"], 17, 10, 20, 100, 23],
    },
  });
  map.addLayer({
    id: "fuel-count",
    source: "stations",
    type: "symbol",
    filter: ["has", "point_count"],
    layout: {
      "text-field": ["get", "point_count_abbreviated"],
      "text-size": 14,
      "text-font": ["Noto Sans Bold"],
      "text-allow-overlap": true,
    },
    paint: { "text-color": "white" },
  });
  map.addLayer({
    id: "fuel-pin",
    source: "stations",
    type: "symbol",
    filter: ["!", ["has", "point_count"]],
    layout: {
      "icon-image": ["get", "status"],
      "icon-anchor": "bottom",
      "icon-offset": [0, 6],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  });
  map.addLayer({
    id: "user-location",
    source: "driver",
    type: "circle",
    paint: {
      "circle-radius": 8,
      "circle-color": "#2060ef",
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 3,
    },
  });
  map.addLayer({
    id: "selected-ring",
    source: "selection",
    type: "circle",
    paint: {
      "circle-radius": 31,
      "circle-translate": [0, -32],
      "circle-color": "#2B68FC",
      "circle-opacity": 0.22,
      "circle-stroke-width": 2,
      "circle-stroke-color": "#1B57D0",
    },
  });
  map.addLayer({
    id: "selected-pin",
    source: "selection",
    type: "symbol",
    layout: {
      "icon-image": ["get", "status"],
      "icon-anchor": "bottom",
      "icon-offset": [0, 6],
      "icon-size": 1.26,
      "icon-allow-overlap": true,
    },
  });
}

function stationFeature(place: Place): GeoJSON.Feature<GeoJSON.Point> {
  return {
    type: "Feature",
    id: place.id,
    geometry: { type: "Point", coordinates: place.point },
    properties: { station: place.id, status: place.status },
  };
}

function updatePins(
  source: GeoJSONSource,
  previous: Map<string, Place>,
  next: Map<string, Place>,
) {
  const remove = Array.from(previous.keys()).filter((id) => !next.has(id));
  const add: GeoJSON.Feature[] = [];
  const update = [];
  for (const [id, place] of next) {
    const before = previous.get(id);
    if (!before) add.push(stationFeature(place));
    else if (
      before.status !== place.status ||
      before.point[0] !== place.point[0] ||
      before.point[1] !== place.point[1]
    ) {
      update.push({
        id,
        newGeometry: stationFeature(place).geometry,
        addOrUpdateProperties: [{ key: "status", value: place.status }],
      });
    }
  }
  if (add.length || remove.length || update.length)
    return source.updateData({ add, remove, update });
}

function stylePalette(style: StyleSpecification, dark: boolean) {
  const land = dark ? "#192537" : "#edf0f4";
  const water = dark ? "#153b59" : "#a6d6f7";
  const park = dark ? "#20433e" : "#c6ead4";
  const roads = dark ? "#495a72" : "#ffffff";
  const edges = dark ? "#35445a" : "#d7dee6";
  style.layers = style.layers.filter(
    (layer) => !/^poi_|shield|building-3d|road_area_pattern/.test(layer.id),
  );
  for (const layer of style.layers) {
    const id = layer.id;
    if (layer.type === "background") layer.paint = { "background-color": land };
    if (layer.type === "fill") {
      let color = land;
      if (/park|wood|grass|cemetery|pitch|track|wetland/.test(id)) color = park;
      if (id === "water") color = water;
      if (id === "building") color = edges;
      layer.paint = { "fill-color": color };
    }
    if (layer.type === "line") {
      let color = roads;
      if (/rail|casing|boundary|aeroway/.test(id)) color = edges;
      if (id.startsWith("waterway")) color = water;
      if (id === "park_outline") color = park;
      layer.paint = { ...layer.paint, "line-color": color };
    }
    if (layer.type === "symbol" && layer.layout?.["text-field"]) {
      const major = id.startsWith("label_city");
      layer.layout["text-field"] = [
        "coalesce",
        ["get", "name:ru"],
        ["get", "name:nonlatin"],
        ["get", "name"],
      ];
      if (id === "label_other") {
        layer.layout["text-font"] = ["Noto Sans Regular"];
        layer.layout["text-transform"] = "none";
      }
      layer.paint = {
        ...layer.paint,
        "text-color": major
          ? dark
            ? "#ecf1ff"
            : "#273854"
          : dark
            ? "#c2d0e3"
            : "#63728a",
        "text-halo-color": land,
        "text-halo-width": 1.5,
      };
    }
  }
  return style;
}

export default function MapView(props: Props) {
  const { center, places, selected, route, dark, focus, user, accuracy } =
    props;
  const container = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState<LibreMap>();
  const latest = useRef(props);
  const previous = useRef(new Map<string, Place>());
  const selectedPlace = places.find((place) => place.id === selected);
  latest.current = props;

  useEffect(() => {
    const element = container.current!;
    let map: LibreMap;
    let disposed = false;
    let failed = false;
    function fail() {
      if (disposed || failed) return;
      failed = true;
      latest.current.onFailure();
    }
    try {
      map = new LibreMap({
        container: element,
        style: "https://tiles.openfreemap.org/styles/liberty",
        transformStyle: (_, style) => stylePalette(style, dark),
        center: latest.current.center,
        zoom: element.clientWidth < 600 ? 11.15 : 11.85,
        minZoom: 3,
        maxZoom: 19,
        maxPitch: 45,
        renderWorldCopies: false,
        fadeDuration: 0,
        pixelRatio: Math.min(devicePixelRatio, 2),
        attributionControl: { compact: false },
        locale: {
          "Map.Title": "Карта АЗС",
          "NavigationControl.ZoomIn": "Приблизить",
          "NavigationControl.ZoomOut": "Отдалить",
          "ScaleControl.Meters": "м",
          "ScaleControl.Kilometers": "км",
        },
      });
    } catch {
      fail();
      return;
    }
    const timeout = window.setTimeout(fail, 18000);
    map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    map.addControl(
      new ScaleControl({ maxWidth: 70, unit: "metric" }),
      "bottom-left",
    );
    let tileErrors = 0;
    map.on("error", (event) => {
      const url =
        "url" in event.error ? String(event.error.url) : event.error.message;
      if (url.includes("/fonts/") || url.includes("/sprites/")) return;
      tileErrors++;
      if (
        url.includes("/styles/") ||
        url.endsWith("/planet") ||
        tileErrors >= 4
      )
        fail();
    });
    map.on("sourcedata", (event) => {
      if (
        event.sourceId === "openmaptiles" &&
        event.sourceDataType === "content"
      )
        tileErrors = 0;
    });
    map.on("webglcontextlost", fail);
    map.on("style.load", () => {
      try {
        setupLayers(map);
        setReady(map);
      } catch {
        fail();
      }
    });
    map.on("load", () => window.clearTimeout(timeout));
    map.on("moveend", (event) => {
      if (!event.originalEvent) return;
      const b = map.getBounds();
      latest.current.onArea([
        b.getWest(),
        b.getSouth(),
        b.getEast(),
        b.getNorth(),
      ]);
    });
    map.on("mousemove", (event) => {
      if (!map.getLayer("fuel-pin")) return;
      map.getCanvas().style.cursor = latest.current.pick
        ? "crosshair"
        : map.queryRenderedFeatures(event.point, { layers: markerLayers })
              .length
          ? "pointer"
          : "";
    });
    map.on("click", async (event) => {
      if (latest.current.pick) {
        latest.current.onPoint(event.lngLat.toArray());
        return;
      }
      if (!map.getLayer("fuel-pin")) return;
      const { x, y } = event.point;
      const [hit] = map.queryRenderedFeatures(
        [
          [x - 5, y - 5],
          [x + 5, y + 5],
        ],
        { layers: markerLayers },
      );
      if (!hit || hit.geometry.type !== "Point") return;
      if (hit.properties.cluster) {
        try {
          const zoom = await map
            .getSource<GeoJSONSource>("stations")!
            .getClusterExpansionZoom(hit.properties.cluster_id);
          if (!disposed)
            map.easeTo({
              center: hit.geometry.coordinates as Point,
              zoom: zoom + 0.3,
              duration: 260,
            });
        } catch {
          /* Replaced by a newer snapshot during the gesture. */
        }
      } else latest.current.onSelect(hit.properties.station);
    });
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      previous.current.clear();
      setReady(undefined);
      map.remove();
    };
  }, [dark]);

  useEffect(() => {
    ready?.jumpTo({
      center,
      zoom: ready.getContainer().clientWidth < 600 ? 11.15 : 11.85,
    });
  }, [ready, center[0], center[1]]);

  useEffect(() => {
    if (!ready) return;
    const source = ready.getSource<GeoJSONSource>("stations");
    if (!source) return;
    const next = new Map(
      places
        .filter((place) => place.id !== selected)
        .map((place) => [place.id, place]),
    );
    updatePins(source, previous.current, next)?.catch(() =>
      latest.current.onFailure(),
    );
    previous.current = next;
  }, [ready, places, selected]);

  useEffect(() => {
    ready
      ?.getSource<GeoJSONSource>("selection")
      ?.setData(selectedPlace ? stationFeature(selectedPlace) : empty);
  }, [
    ready,
    selectedPlace?.id,
    selectedPlace?.status,
    selectedPlace?.point[0],
    selectedPlace?.point[1],
  ]);

  useEffect(() => {
    if (!ready) return;
    const source = ready.getSource<GeoJSONSource>("driver");
    if (!user) {
      source?.setData(empty);
      return;
    }
    const metersPerPixel =
      (40075016.69 * Math.cos((user[1] * Math.PI) / 180)) / (512 * 2 ** 20);
    source?.setData({
      type: "Feature",
      geometry: { type: "Point", coordinates: user },
      properties: { radius: (accuracy ?? 0) / metersPerPixel },
    });
  }, [ready, user?.[0], user?.[1], accuracy]);

  useEffect(() => {
    if (!ready || route) return;
    const target = focus ?? selectedPlace?.point;
    if (target)
      ready.easeTo({
        center: target,
        zoom: Math.max(ready.getZoom(), 13.7),
        duration: 270,
      });
  }, [ready, focus?.[0], focus?.[1], selectedPlace?.id, route]);

  useEffect(() => {
    if (!ready) return;
    const source = ready.getSource<GeoJSONSource>("trip");
    if (!route?.coordinates.length) {
      source?.setData(empty);
      return;
    }
    source?.setData({ type: "LineString", coordinates: route.coordinates });
    const bounds = new LngLatBounds();
    for (const point of route.coordinates) bounds.extend(point);
    ready.fitBounds(bounds, {
      padding: Math.min(64, ready.getContainer().clientHeight / 4),
      maxZoom: 16,
      duration: 300,
    });
  }, [ready, route]);

  // MapLibre owns additional classes on this element. Keep className stable across gestures.
  return (
    <div
      ref={container}
      className="fuel-map"
      data-picking={props.pick}
      data-dark={dark}
    />
  );
}
