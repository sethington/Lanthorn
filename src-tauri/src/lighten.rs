//! Thins a downloaded model that is too heavy to draw live.
//!
//! The catalog's polygon counts can't be trusted (a tree listed at 312 thousand holds 3.9 million triangles, in a 208 MB
//! file, and a scene stands three of them). Foliage is made of very many small separate pieces (each leaf and twig), so
//! one in `k` of them is kept and drawn larger, which covers about the same area. Larger pieces (a trunk, a rock, a
//! chair) are never touched. The model is rewritten in place, once, and marked.

use serde_json::{json, Value};
use std::path::Path;

/// Above this many triangles a model is thinned.
const BUDGET: usize = 800_000;
/// A piece with no more triangles than this is a leaf or a twig.
const SMALL: u32 = 200;
/// At most one piece in this many is kept: fewer and a crown turns into scattered scraps.
const MOST: usize = 12;

/// Returns true when the model was rewritten. A model it can't safely rewrite (skinned, animated, morphed, several
/// buffers) is left as it is.
pub fn lighten(gltf: &Path) -> Result<bool, String> {
    lighten_to(gltf, BUDGET)
}

fn n(v: &Value) -> Option<usize> {
    v.as_u64().map(|x| x as usize)
}

/// An accessor's elements as bytes, tightly packed.
fn elements(g: &Value, bin: &[u8], accessor: usize) -> Option<(Vec<u8>, usize)> {
    let a = &g["accessors"][accessor];
    if !a["sparse"].is_null() {
        return None;
    }
    let size = match n(&a["componentType"])? {
        5120 | 5121 => 1,
        5122 | 5123 => 2,
        5125 | 5126 => 4,
        _ => return None,
    } * match a["type"].as_str()? {
        "SCALAR" => 1,
        "VEC2" => 2,
        "VEC3" => 3,
        "VEC4" => 4,
        _ => return None,
    };
    let view = &g["bufferViews"][n(&a["bufferView"])?];
    let stride = n(&view["byteStride"]).unwrap_or(size);
    let start = n(&view["byteOffset"]).unwrap_or(0) + n(&a["byteOffset"]).unwrap_or(0);
    let count = n(&a["count"])?;
    let mut out = Vec::with_capacity(count * size);
    for i in 0..count {
        out.extend_from_slice(bin.get(start + i * stride..start + i * stride + size)?);
    }
    Some((out, size))
}

struct Part {
    mesh: usize,
    prim: usize,
    indices: Vec<u32>,
    /// attribute name, its accessor, its elements and their size
    attrs: Vec<(String, usize, Vec<u8>, usize)>,
    /// each triangle's piece (its root vertex), and each piece's triangle count
    piece: Vec<u32>,
    size: Vec<u32>,
}

fn find(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x {
        parent[x as usize] = parent[parent[x as usize] as usize];
        x = parent[x as usize];
    }
    x
}

fn lighten_to(gltf: &Path, budget: usize) -> Result<bool, String> {
    let text = std::fs::read_to_string(gltf).map_err(|e| e.to_string())?;
    let mut g: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    if g["asset"]["extras"]["lightened"] == json!(true) {
        return Ok(false);
    }
    // the count first, from the JSON alone: nearly every model is fine and is left without reading its data
    let meshes = g["meshes"].as_array().cloned().unwrap_or_default();
    let total: usize = meshes.iter().flat_map(|m| m["primitives"].as_array().cloned().unwrap_or_default()).filter_map(|p| n(&p["indices"]).and_then(|i| n(&g["accessors"][i]["count"]))).map(|c| c / 3).sum();
    if total <= budget {
        return Ok(false);
    }
    let plain = g["skins"].is_null() && g["animations"].is_null() && g["buffers"].as_array().is_some_and(|b| b.len() == 1) && !g["images"].as_array().is_some_and(|i| i.iter().any(|i| !i["bufferView"].is_null()));
    let triangles_only = meshes.iter().flat_map(|m| m["primitives"].as_array().cloned().unwrap_or_default()).all(|p| n(&p["mode"]).unwrap_or(4) == 4 && !p["indices"].is_null() && p["targets"].is_null() && p["extensions"].is_null());
    if !plain || !triangles_only {
        return Ok(false);
    }
    let Some(uri) = g["buffers"][0]["uri"].as_str().map(String::from) else { return Ok(false) };
    if uri.starts_with("data:") || uri.contains("..") {
        return Ok(false);
    }
    let dir = gltf.parent().ok_or("no folder")?;
    let bin = std::fs::read(dir.join(&uri)).map_err(|e| e.to_string())?;

    let mut parts = Vec::new();
    for (mi, m) in meshes.iter().enumerate() {
        for (pi, p) in m["primitives"].as_array().cloned().unwrap_or_default().iter().enumerate() {
            let Some((raw, width)) = n(&p["indices"]).and_then(|i| elements(&g, &bin, i)) else { return Ok(false) };
            let indices: Vec<u32> = raw.chunks_exact(width).map(|c| c.iter().rev().fold(0u32, |v, b| (v << 8) | *b as u32)).collect();
            let mut attrs = Vec::new();
            for (name, a) in p["attributes"].as_object().ok_or("a primitive without attributes")? {
                let Some((data, size)) = n(a).and_then(|a| elements(&g, &bin, a)) else { return Ok(false) };
                attrs.push((name.clone(), n(a).unwrap_or(0), data, size));
            }
            let vertices = attrs.iter().find(|a| a.0 == "POSITION").map(|a| a.2.len() / a.3).ok_or("a primitive without positions")?;
            if indices.iter().any(|&i| i as usize >= vertices) {
                return Err("an index past the vertices".into());
            }
            // pieces: triangles joined by shared vertices
            let mut parent: Vec<u32> = (0..vertices as u32).collect();
            for t in indices.chunks_exact(3) {
                let a = find(&mut parent, t[0]);
                for &v in &t[1..] {
                    let b = find(&mut parent, v);
                    if b != a {
                        parent[b as usize] = a;
                    }
                }
            }
            let piece: Vec<u32> = indices.chunks_exact(3).map(|t| find(&mut parent, t[0])).collect();
            let mut size = vec![0u32; vertices];
            for &r in &piece {
                size[r as usize] += 1;
            }
            parts.push(Part { mesh: mi, prim: pi, indices, attrs, piece, size });
        }
    }
    let small: usize = parts.iter().map(|p| p.piece.iter().filter(|&&r| p.size[r as usize] <= SMALL).count()).sum();
    let big = total - small.min(total);
    let room = budget.saturating_sub(big).max(budget / 4);
    let k = small.div_ceil(room).clamp(1, MOST);
    if k < 2 {
        return Ok(false);
    }
    let grow = ((k as f32).sqrt() * 0.9).min(3.0);
    let kept = |root: u32| (root.wrapping_mul(2_654_435_761) >> 8) as usize % k == 0;

    let mut out: Vec<u8> = Vec::new();
    let mut views: Vec<Value> = Vec::new();
    let mut accessors: Vec<Value> = Vec::new();
    let mut put = |data: &[u8], mut accessor: Value, target: u32| -> usize {
        while out.len() % 4 != 0 {
            out.push(0);
        }
        // (vertex data of a size that isn't a multiple of 4 is padded out to one, as glTF asks)
        let count = n(&accessor["count"]).unwrap_or(1).max(1);
        let size = data.len() / count;
        let stride = if target == 34962 { size.div_ceil(4) * 4 } else { size };
        let offset = out.len();
        for element in data.chunks(size.max(1)) {
            out.extend_from_slice(element);
            out.resize(out.len() + stride - size, 0);
        }
        let mut view = json!({"buffer": 0, "byteOffset": offset, "byteLength": out.len() - offset, "target": target});
        if stride != size {
            view["byteStride"] = json!(stride);
        }
        views.push(view);
        accessor["bufferView"] = json!(views.len() - 1);
        accessor["byteOffset"] = json!(0);
        accessors.push(accessor);
        accessors.len() - 1
    };

    for part in &parts {
        let float3 = |d: &[u8], i: usize| -> [f32; 3] { std::array::from_fn(|j| f32::from_le_bytes([d[i * 12 + j * 4], d[i * 12 + j * 4 + 1], d[i * 12 + j * 4 + 2], d[i * 12 + j * 4 + 3]])) };
        let mut positions = part.attrs.iter().find(|a| a.0 == "POSITION").filter(|a| a.3 == 12).map(|a| a.2.clone()).ok_or("positions that aren't three floats")?;
        // each kept leaf grows about its own middle
        let vertices = positions.len() / 12;
        let mut sum = vec![[0f64; 4]; vertices];
        let mut owner = vec![u32::MAX; vertices];
        for (t, &root) in part.piece.iter().enumerate() {
            if part.size[root as usize] <= SMALL && kept(root) {
                for &v in &part.indices[t * 3..t * 3 + 3] {
                    if owner[v as usize] == u32::MAX {
                        owner[v as usize] = root;
                        let p = float3(&positions, v as usize);
                        let s = &mut sum[root as usize];
                        for j in 0..3 {
                            s[j] += p[j] as f64;
                        }
                        s[3] += 1.0;
                    }
                }
            }
        }
        for v in 0..vertices {
            if owner[v] != u32::MAX {
                let s = sum[owner[v] as usize];
                let p = float3(&positions, v);
                for j in 0..3 {
                    let mid = (s[j] / s[3]) as f32;
                    positions[v * 12 + j * 4..v * 12 + j * 4 + 4].copy_from_slice(&(mid + (p[j] - mid) * grow).to_le_bytes());
                }
            }
        }
        // the vertices the kept triangles use, in order
        let mut remap = vec![u32::MAX; vertices];
        let mut used: Vec<u32> = Vec::new();
        let mut indices: Vec<u8> = Vec::new();
        let mut count = 0;
        for (t, &root) in part.piece.iter().enumerate() {
            if part.size[root as usize] <= SMALL && !kept(root) {
                continue;
            }
            for &v in &part.indices[t * 3..t * 3 + 3] {
                if remap[v as usize] == u32::MAX {
                    remap[v as usize] = used.len() as u32;
                    used.push(v);
                }
                indices.extend_from_slice(&remap[v as usize].to_le_bytes());
                count += 1;
            }
        }
        if count == 0 {
            return Ok(false);
        }
        for (name, from, data, size) in &part.attrs {
            let src = if name == "POSITION" { &positions } else { data };
            let mut picked = Vec::with_capacity(used.len() * size);
            for &v in &used {
                picked.extend_from_slice(&src[v as usize * size..(v as usize + 1) * size]);
            }
            let mut a = g["accessors"][*from].clone();
            a["count"] = json!(used.len());
            let obj = a.as_object_mut().ok_or("a bad accessor")?;
            obj.remove("min");
            obj.remove("max");
            if name == "POSITION" {
                let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
                for i in 0..used.len() {
                    let p = float3(&picked, i);
                    for j in 0..3 {
                        lo[j] = lo[j].min(p[j]);
                        hi[j] = hi[j].max(p[j]);
                    }
                }
                a["min"] = json!(lo);
                a["max"] = json!(hi);
            }
            let id = put(&picked, a, 34962);
            g["meshes"][part.mesh]["primitives"][part.prim]["attributes"][name] = json!(id);
        }
        let id = put(&indices, json!({"componentType": 5125, "type": "SCALAR", "count": count}), 34963);
        g["meshes"][part.mesh]["primitives"][part.prim]["indices"] = json!(id);
    }

    let light = format!("{}.light.bin", uri.trim_end_matches(".bin"));
    g["accessors"] = json!(accessors);
    g["bufferViews"] = json!(views);
    g["buffers"][0] = json!({"uri": light, "byteLength": out.len()});
    g["asset"]["extras"]["lightened"] = json!(true);
    std::fs::write(dir.join(&light), &out).map_err(|e| e.to_string())?;
    let tmp = gltf.with_extension("gltf.tmp");
    std::fs::write(&tmp, g.to_string()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, gltf).map_err(|e| e.to_string())?;
    // the heavy data goes, unless another resolution of the model reads it too
    let shared = std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten().any(|e| e.path().extension().is_some_and(|x| x == "gltf") && std::fs::read_to_string(e.path()).is_ok_and(|t| t.contains(&format!("\"{uri}\""))));
    if !shared {
        let _ = std::fs::remove_file(dir.join(&uri));
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A "tree": one big piece of 300 triangles (a strip) and 400 separate leaves of one triangle each.
    fn tree(dir: &Path) -> std::path::PathBuf {
        let mut pos: Vec<f32> = Vec::new();
        let mut idx: Vec<u16> = Vec::new();
        for i in 0..302 {
            pos.extend([i as f32 * 0.01, (i % 2) as f32 * 0.1, 0.0]);
        }
        for i in 0..300u16 {
            idx.extend([i, i + 1, i + 2]);
        }
        for leaf in 0..400u16 {
            let base = (pos.len() / 3) as u16;
            let x = leaf as f32;
            pos.extend([x, 1.0, 0.0, x + 0.1, 1.0, 0.0, x, 1.1, 0.0]);
            idx.extend([base, base + 1, base + 2]);
        }
        let mut bin: Vec<u8> = pos.iter().flat_map(|v| v.to_le_bytes()).collect();
        let at = bin.len();
        bin.extend(idx.iter().flat_map(|v| v.to_le_bytes()));
        std::fs::write(dir.join("t.bin"), &bin).unwrap();
        let g = json!({"asset": {"version": "2.0"}, "buffers": [{"uri": "t.bin", "byteLength": bin.len()}],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": at}, {"buffer": 0, "byteOffset": at, "byteLength": bin.len() - at}],
            "accessors": [{"bufferView": 0, "componentType": 5126, "type": "VEC3", "count": pos.len() / 3}, {"bufferView": 1, "componentType": 5123, "type": "SCALAR", "count": idx.len()}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}]});
        let p = dir.join("t_1k.gltf");
        std::fs::write(&p, g.to_string()).unwrap();
        p
    }

    #[test]
    fn leaves_are_thinned_and_the_trunk_is_kept() {
        let dir = std::env::temp_dir().join(format!("lighten-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = tree(&dir);
        assert!(!lighten_to(&p, 700).unwrap(), "a model within budget is left alone");
        assert!(lighten_to(&p, 400).unwrap());
        let g: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        let tris = n(&g["accessors"][n(&g["meshes"][0]["primitives"][0]["indices"]).unwrap()]["count"]).unwrap() / 3;
        assert!(tris > 300 && tris < 450, "300 of trunk and about a quarter of the leaves, not {tris}");
        let bin = std::fs::read(dir.join("t.light.bin")).unwrap();
        assert_eq!(bin.len(), n(&g["buffers"][0]["byteLength"]).unwrap());
        assert!(!dir.join("t.bin").exists());
        assert!(!lighten_to(&p, 400).unwrap(), "and only once");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// LIGHTEN=path/to/model.gltf cargo test --release lighten_a_real_model -- --ignored  (rewrites it: give it a copy)
    #[test]
    #[ignore]
    fn lighten_a_real_model() {
        let p = std::env::var("LIGHTEN").expect("LIGHTEN=model.gltf");
        println!("rewritten: {}", lighten(Path::new(&p)).unwrap());
    }
}
