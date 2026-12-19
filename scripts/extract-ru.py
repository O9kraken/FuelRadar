"""Extract OSM fuel geometries inside checked administrative polygons, offline."""

import argparse
import json
import math
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import osmium as osm
from shapely import LineString, Point, STRtree, from_wkb, prepare
from shapely.affinity import scale


ROAD_CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary",
                "residential", "unclassified", "living_street"]


def add_landmarks(results, roads, names):
    """Only add a named road nearby, never infer an address or entrance."""
    tree = STRtree(roads)
    for city in results:
        for item in city["stations"]:
            tags = item["tags"]
            if any(tags.get(k) for k in ("addr:street", "addr:place", "addr:full")):
                continue
            point = Point(item["point"])
            factor = math.cos(math.radians(point.y))
            choice = None
            best_distance = 150
            for idx in tree.query(point.buffer(0.003)):
                road = scale(roads[idx], xfact=factor, origin=point)
                distance = point.distance(road) * 111320
                if distance < best_distance:
                    best_distance, choice = distance, names[idx]
            if choice:
                item["nearby"] = choice


def extract_region(path: Path, city_ids: set[int], border_m: int):
    source = osm.FileProcessor(path)
    timestamp = source.header.get("osmosis_replication_timestamp")
    if not timestamp:
        raise ValueError(f"{path}: missing OSM base timestamp")

    nodes = {}
    boundaries = {}
    features = []
    centers = {}
    city_names = {}
    factory = osm.geom.WKBFactory()
    # Keep only referenced geometries in the in-memory location index.
    with TemporaryDirectory() as folder:
        subset = Path(folder, "fuel.osm.pbf")
        query = osm.filter.TagFilter(("amenity", "fuel"), ("boundary", "administrative"),
                                     *(("highway", road) for road in ROAD_CLASSES))
        with osm.BackReferenceWriter(subset, path) as writer:
            for item in source.with_filter(query):
                if item.is_relation() and item.id in city_ids:
                    centers[item.id] = next(m.ref for m in item.members if m.role == "admin_centre" and m.type == "n")
                    city_names[item.id] = item.tags["name"]
                    writer.add(item)
                elif item.tags.get("amenity") == "fuel":
                    writer.add(item)
                elif item.is_way() and "highway" in item.tags and item.tags.get("name"):
                    writer.add(item)

        for item in osm.FileProcessor(subset, osm.osm.NODE).with_filter(osm.filter.IdFilter(list(centers.values()))):
            nodes[item.id] = Point(item.location.lon, item.location.lat)
        roads, names = [], []
        stream = osm.FileProcessor(subset).with_areas()
        for item in stream.with_filter(osm.filter.KeyFilter("boundary", "highway", "amenity")):
            if item.is_node():
                if item.tags.get("amenity") != "fuel":
                    continue
                geometry = Point(item.location.lon, item.location.lat)
                ref = f"node-{item.id}"
            elif item.is_way() and item.tags.get("highway") and item.tags.get("name"):
                points = [(n.lon, n.lat) for n in item.nodes if n.location.valid()]
                if len(points) == len(item.nodes) and len(points) >= 2:
                    roads.append(LineString(points))
                    names.append(item.tags["name"])
                continue
            elif item.is_area():
                ref_id = item.orig_id()
                geometry = from_wkb(factory.create_multipolygon(item))
                if not item.from_way() and ref_id in city_ids:
                    if not geometry.is_valid or geometry.is_empty:
                        raise ValueError(f"Invalid boundary {ref_id}")
                    boundaries[ref_id] = geometry
                    continue
                if item.tags.get("amenity") != "fuel":
                    continue
                ref = f"{'way' if item.from_way() else 'relation'}-{ref_id}"
            else:
                continue
            if geometry.is_valid and not geometry.is_empty:
                features.append((ref, geometry, dict(item.tags)))

    result = []
    for city_id in sorted(city_ids):
        if city_id not in boundaries:
            raise ValueError(f"Missing complete boundary {city_id} in {path}")
        boundary = boundaries[city_id]
        center = nodes[centers[city_id]]
        prepare(boundary)
        if not boundary.covers(center):
            raise ValueError(f"Invalid center {city_id}")
        stations = []
        border = []
        for ref, geometry, tags in features:
            point = geometry.representative_point()
            if boundary.covers(point):
                stations.append({"ref": ref, "point": list(point.coords[0]), "tags": tags})
            elif border_m and boundary.distance(point) * 111320 * math.cos(math.radians(point.y)) <= border_m:
                # Conservative outer bound for the manual review queue only.
                border.append(ref)
        result.append({
            "id": city_id,
            "name": city_names[city_id],
            "center": list(center.coords[0]),
            "timestamp": timestamp,
            "stations": stations,
            "border_review": border,
        })
    add_landmarks(result, roads, names)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("relations", type=int, nargs="+")
    parser.add_argument("--border", type=int, default=0)
    args = parser.parse_args()
    json.dump(extract_region(args.input, set(args.relations), args.border), sys.stdout)
