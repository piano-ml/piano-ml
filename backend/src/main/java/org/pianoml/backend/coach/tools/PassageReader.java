package org.pianoml.backend.coach.tools;

import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;
import org.xml.sax.InputSource;

import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The notes of a few measures of a MusicXML score, as short text a teacher reads (coach tool get_passage): per
 * hand, the notes in order with their fingering, durations, ties, chords and voices, and the marks of each measure
 * (dynamics, tempo, words, key and time changes, repeats). Measures are counted as the score lists them, 1-based,
 * like the measure range of the player. Only score-partwise MusicXML.
 */
final class PassageReader {

  static final String LEGEND = "Per hand, the notes in order, space separated. A note is its pitch (C4 = middle C), "
    + "-finger when printed, then :duration (w h q e s t x = whole to 64th, '.' dotted, '~' tied to the next); "
    + "a chord joins its notes with +; r is a rest; g before a note marks a grace note; // separates the voices of one hand.";

  private static final String[] MAJOR = {"Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"};
  private static final String[] MINOR = {"Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#", "G#", "D#", "A#"};
  private static final Map<String, String> DURATIONS = Map.of("whole", "w", "half", "h", "quarter", "q", "eighth", "e",
    "16th", "s", "32nd", "t", "64th", "x", "breve", "w");

  /** The passage could not be read: not MusicXML, or not score-partwise. */
  static final class UnreadableException extends Exception {
    UnreadableException(String message) {
      super(message);
    }
  }

  /** The key and time in force at the start of the passage, and its measures. */
  record Passage(String key, String time, int measureCount, List<Map<String, Object>> measures) {
  }

  private PassageReader() {
  }

  static Passage read(byte[] xml, int from, int to) throws UnreadableException {
    Element root = parse(xml).getDocumentElement();
    if (!"score-partwise".equals(root.getLocalName() == null ? root.getNodeName() : root.getLocalName())) {
      throw new UnreadableException("Only score-partwise MusicXML can be read.");
    }
    List<Element> parts = children(root, "part");
    if (parts.isEmpty()) {
      throw new UnreadableException("The score has no part.");
    }
    List<String> hands = handNames(parts);
    List<List<Element>> measuresByPart = parts.stream().map(part -> children(part, "measure")).toList();
    int measureCount = measuresByPart.get(0).size();

    String key = null;
    String time = null;
    List<Map<String, Object>> measures = new ArrayList<>();
    for (int index = 1; index <= Math.min(to, measureCount); index++) {
      Element first = measuresByPart.get(0).get(index - 1);
      List<String> marks = new ArrayList<>();
      for (Element attributes : children(first, "attributes")) {
        String k = keyOf(attributes);
        String t = timeOf(attributes);
        if (k != null && index >= from && index > 1) marks.add("key " + k);
        if (t != null && index >= from && index > 1) marks.add("time " + t);
        key = k != null ? k : key;
        time = t != null ? t : time;
      }
      if (index < from) {
        continue;
      }
      Map<String, Object> measure = new LinkedHashMap<>();
      measure.put("measure", index);
      String number = first.getAttribute("number");
      if (!number.isBlank() && !number.equals(String.valueOf(index))) {
        measure.put("printed", number);
      }
      int handIndex = 0;
      for (int p = 0; p < parts.size(); p++) {
        List<Element> partMeasures = measuresByPart.get(p);
        Map<Integer, Map<String, List<String>>> staves = index <= partMeasures.size()
          ? notesByStaff(partMeasures.get(index - 1)) : Map.of();
        int staffCount = Math.max(1, staffCount(parts.get(p)));
        for (int staff = 1; staff <= staffCount; staff++) {
          String hand = handIndex < hands.size() ? hands.get(handIndex) : "part" + (handIndex + 1);
          handIndex++;
          Map<String, List<String>> voices = staves.get(staff);
          if (voices != null && !voices.isEmpty()) {
            measure.put(hand, String.join(" // ", voices.values().stream().map(v -> String.join(" ", v)).toList()));
          }
        }
      }
      marks.addAll(marksOf(first));
      if (!marks.isEmpty()) {
        measure.put("marks", marks);
      }
      measures.add(measure);
    }
    return new Passage(key, time, measureCount, measures);
  }

  /** rh and lh for the staves of a piano part (or for two one-staff parts); other staves are part3, part4... */
  private static List<String> handNames(List<Element> parts) {
    List<String> names = new ArrayList<>();
    int total = parts.stream().mapToInt(part -> Math.max(1, staffCount(part))).sum();
    if (total >= 1) names.add("rh");
    if (total >= 2) names.add("lh");
    return names;
  }

  private static int staffCount(Element part) {
    for (Element measure : children(part, "measure")) {
      for (Element attributes : children(measure, "attributes")) {
        String staves = text(attributes, "staves");
        if (staves != null) {
          return Integer.parseInt(staves.trim());
        }
      }
    }
    return 1;
  }

  /** The notes of a measure: staff, then voice (in order of appearance), then the notes. */
  private static Map<Integer, Map<String, List<String>>> notesByStaff(Element measure) {
    Map<Integer, Map<String, List<String>>> staves = new LinkedHashMap<>();
    for (Element note : children(measure, "note")) {
      int staff = parseInt(text(note, "staff"), 1);
      String voice = text(note, "voice") == null ? "1" : text(note, "voice").trim();
      List<String> tokens = staves.computeIfAbsent(staff, s -> new LinkedHashMap<>()).computeIfAbsent(voice, v -> new ArrayList<>());
      String pitch = pitchOf(note);
      if (child(note, "chord") != null && !tokens.isEmpty() && pitch != null) {
        // A chord note: joined to the previous note, before its duration
        String previous = tokens.remove(tokens.size() - 1);
        int colon = previous.indexOf(':');
        tokens.add(colon < 0 ? previous + "+" + pitch : previous.substring(0, colon) + "+" + pitch + previous.substring(colon));
        continue;
      }
      tokens.add((child(note, "grace") != null ? "g" : "") + (pitch == null ? "r" : pitch) + ":" + durationOf(note));
    }
    return staves;
  }

  /** Pitch with octave and fingering ("F#4-3"), null for a rest. */
  private static String pitchOf(Element note) {
    Element pitch = child(note, "pitch");
    if (pitch == null) {
      return null;
    }
    int alter = (int) Math.round(Double.parseDouble(text(pitch, "alter") == null ? "0" : text(pitch, "alter").trim()));
    String accidental = alter > 0 ? "#".repeat(alter) : "b".repeat(-alter);
    String name = text(pitch, "step").trim() + accidental + text(pitch, "octave").trim();
    Element notations = child(note, "notations");
    Element technical = notations == null ? null : child(notations, "technical");
    String finger = technical == null ? null : text(technical, "fingering");
    return finger == null || finger.isBlank() ? name : name + "-" + finger.trim();
  }

  private static String durationOf(Element note) {
    String type = text(note, "type");
    String duration = type == null ? "?" : DURATIONS.getOrDefault(type.trim(), "?");
    duration += ".".repeat(children(note, "dot").size());
    for (Element tie : children(note, "tie")) {
      if ("start".equals(tie.getAttribute("type"))) {
        return duration + "~";
      }
    }
    return duration;
  }

  /** Dynamics, words, tempo and repeat signs of a measure, in order. */
  private static List<String> marksOf(Element measure) {
    List<String> marks = new ArrayList<>();
    NodeList nodes = measure.getChildNodes();
    for (int i = 0; i < nodes.getLength(); i++) {
      if (!(nodes.item(i) instanceof Element element)) continue;
      switch (element.getTagName()) {
        case "direction" -> marks.addAll(directionMarks(element));
        case "barline" -> {
          Element repeat = child(element, "repeat");
          Element ending = child(element, "ending");
          if (ending != null && "start".equals(ending.getAttribute("type"))) marks.add("ending " + ending.getAttribute("number"));
          if (repeat != null) marks.add("forward".equals(repeat.getAttribute("direction")) ? "repeat start |:" : "repeat end :|");
        }
        default -> { }
      }
    }
    return marks;
  }

  private static List<String> directionMarks(Element direction) {
    List<String> marks = new ArrayList<>();
    for (Element type : children(direction, "direction-type")) {
      Element dynamics = child(type, "dynamics");
      if (dynamics != null) {
        NodeList kinds = dynamics.getChildNodes();
        for (int i = 0; i < kinds.getLength(); i++) {
          if (kinds.item(i) instanceof Element kind) marks.add(kind.getTagName());
        }
      }
      String words = text(type, "words");
      if (words != null && !words.isBlank()) marks.add(words.trim());
      Element metronome = child(type, "metronome");
      if (metronome != null && text(metronome, "per-minute") != null) {
        marks.add("tempo " + text(metronome, "beat-unit") + " = " + text(metronome, "per-minute").trim());
      }
      if (child(type, "wedge") != null) {
        String wedge = child(type, "wedge").getAttribute("type");
        if ("crescendo".equals(wedge) || "diminuendo".equals(wedge)) marks.add(wedge);
      }
      if (child(type, "pedal") != null) {
        marks.add("pedal " + child(type, "pedal").getAttribute("type"));
      }
    }
    return marks;
  }

  private static String keyOf(Element attributes) {
    Element key = child(attributes, "key");
    String fifths = key == null ? null : text(key, "fifths");
    if (fifths == null) return null;
    int index = Integer.parseInt(fifths.trim()) + 7;
    if (index < 0 || index >= MAJOR.length) return null;
    boolean minor = "minor".equals(text(key, "mode") == null ? null : text(key, "mode").trim());
    return minor ? MINOR[index] + " minor" : MAJOR[index] + " major";
  }

  private static String timeOf(Element attributes) {
    Element time = child(attributes, "time");
    if (time == null || text(time, "beats") == null) return null;
    return text(time, "beats").trim() + "/" + text(time, "beat-type").trim();
  }

  private static Document parse(byte[] xml) throws UnreadableException {
    try {
      DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
      // MusicXML declares a DTD: allowed, but neither it nor any external entity is ever loaded
      factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
      factory.setFeature("http://apache.org/xml/features/nonvalidating/load-external-dtd", false);
      factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
      factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
      factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
      factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
      factory.setXIncludeAware(false);
      factory.setExpandEntityReferences(false);
      factory.setNamespaceAware(false);
      DocumentBuilder builder = factory.newDocumentBuilder();
      builder.setErrorHandler(null);
      return builder.parse(new InputSource(new ByteArrayInputStream(xml)));
    } catch (Exception e) {
      throw new UnreadableException("The score's MusicXML cannot be read.");
    }
  }

  private static List<Element> children(Element parent, String name) {
    List<Element> found = new ArrayList<>();
    NodeList nodes = parent.getChildNodes();
    for (int i = 0; i < nodes.getLength(); i++) {
      Node node = nodes.item(i);
      if (node instanceof Element element && name.equals(element.getTagName())) {
        found.add(element);
      }
    }
    return found;
  }

  private static Element child(Element parent, String name) {
    List<Element> found = children(parent, name);
    return found.isEmpty() ? null : found.get(0);
  }

  private static String text(Element parent, String name) {
    Element element = child(parent, name);
    return element == null ? null : element.getTextContent();
  }

  private static int parseInt(String value, int fallback) {
    try {
      return value == null ? fallback : Integer.parseInt(value.trim());
    } catch (NumberFormatException e) {
      return fallback;
    }
  }
}
