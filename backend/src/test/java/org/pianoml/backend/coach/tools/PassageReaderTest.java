package org.pianoml.backend.coach.tools;

import org.junit.jupiter.api.Test;
import org.pianoml.backend.coach.CoachToolException;
import org.pianoml.backend.model.ScoreApiInfo;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** get_passage: the notes of a few measures of a MusicXML score as text a teacher reads. */
class PassageReaderTest {

  /** A piano part on two staves: a pickup, then a measure with fingering, a chord, a tie, two voices and marks. */
  private static final String SCORE = """
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
    <score-partwise version="4.0">
      <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
      <part id="P1">
        <measure number="0" implicit="yes">
          <attributes><divisions>1</divisions><key><fifths>1</fifths><mode>major</mode></key>
            <time><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
          <note><pitch><step>D</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
          <backup><duration>1</duration></backup>
          <note><rest/><duration>1</duration><voice>5</voice><type>quarter</type><staff>2</staff></note>
        </measure>
        <measure number="1">
          <direction><direction-type><dynamics><p/></dynamics></direction-type><staff>1</staff></direction>
          <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome></direction-type></direction>
          <note><pitch><step>F</step><alter>1</alter><octave>5</octave></pitch><duration>2</duration><voice>1</voice><type>half</type><dot/>
            <staff>1</staff><notations><technical><fingering>3</fingering></technical></notations></note>
          <backup><duration>3</duration></backup>
          <note><pitch><step>A</step><octave>4</octave></pitch><duration>3</duration><voice>2</voice><type>half</type><dot/><staff>1</staff></note>
          <backup><duration>3</duration></backup>
          <note><pitch><step>G</step><octave>2</octave></pitch><duration>3</duration><tie type="start"/><voice>5</voice><type>half</type><dot/><staff>2</staff></note>
          <note><chord/><pitch><step>D</step><octave>3</octave></pitch><duration>3</duration><voice>5</voice><type>half</type><dot/><staff>2</staff></note>
          <barline location="right"><repeat direction="backward"/></barline>
        </measure>
        <measure number="2">
          <attributes><key><fifths>-3</fifths><mode>minor</mode></key></attributes>
          <note><grace/><pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>C</step><octave>5</octave></pitch><duration>3</duration><voice>1</voice><type>half</type><dot/><staff>1</staff></note>
          <backup><duration>3</duration></backup>
          <note><pitch><step>G</step><octave>2</octave></pitch><duration>3</duration><voice>5</voice><type>half</type><dot/><staff>2</staff></note>
        </measure>
      </part>
    </score-partwise>
    """;

  private static PassageReader.Passage read(int from, int to) throws Exception {
    return PassageReader.read(SCORE.getBytes(StandardCharsets.UTF_8), from, to);
  }

  @Test
  void readsEachHand_withFingeringChordsTiesVoicesAndMarks() throws Exception {
    PassageReader.Passage passage = read(2, 2);
    assertThat(passage.measureCount()).isEqualTo(3);
    assertThat(passage.key()).isEqualTo("G major"); // in force at the start of the passage
    assertThat(passage.time()).isEqualTo("3/4");
    Map<String, Object> measure = passage.measures().get(0);
    assertThat(measure).containsEntry("measure", 2).containsEntry("printed", "1");
    assertThat(measure.get("rh")).isEqualTo("F#5-3:h. // A4:h.");
    assertThat(measure.get("lh")).isEqualTo("G2+D3:h.~");
    assertThat(measure.get("marks")).isEqualTo(List.of("p", "tempo quarter = 96", "repeat end :|"));
  }

  @Test
  void countsTheMeasuresAsListed_marksKeyChanges_andGraceNotes() throws Exception {
    PassageReader.Passage passage = read(1, 3);
    assertThat(passage.measures()).extracting(m -> m.get("measure")).containsExactly(1, 2, 3);
    assertThat(passage.measures().get(0)).containsEntry("rh", "D5:q").containsEntry("lh", "r:q");
    Map<String, Object> third = passage.measures().get(2);
    assertThat(third.get("rh")).isEqualTo("gBb4:e C5:h.");
    assertThat(third.get("marks")).isEqualTo(List.of("key C minor"));
  }

  @Test
  void refusesWhatIsNotScorePartwise_andNeverResolvesAnExternalEntity() {
    // The DTD URL is not fetched (no network in the test either): parsing works offline
    assertThatThrownBy(() -> PassageReader.read("<score-timewise/>".getBytes(StandardCharsets.UTF_8), 1, 1))
      .isInstanceOf(PassageReader.UnreadableException.class);
    assertThatThrownBy(() -> PassageReader.read("not xml".getBytes(StandardCharsets.UTF_8), 1, 1))
      .isInstanceOf(PassageReader.UnreadableException.class);
    String entity = "<?xml version=\"1.0\"?><!DOCTYPE score-partwise [<!ENTITY x SYSTEM \"file:///etc/passwd\">]>"
      + "<score-partwise><part id=\"P1\"><measure number=\"1\"><direction><direction-type><words>&x;</words>"
      + "</direction-type></direction></measure></part></score-partwise>";
    // An external entity is never resolved: nothing of the file comes out, whether the parse fails or not
    String out;
    try {
      out = PassageReader.read(entity.getBytes(StandardCharsets.UTF_8), 1, 1).measures().toString();
    } catch (PassageReader.UnreadableException e) {
      out = "";
    }
    assertThat(out).doesNotContain("root:");
  }

  @Test
  void theTool_limitsThePassage_andSaysWhenAScoreHasNoNotation() {
    LibraryData library = mock(LibraryData.class);
    ScoreApiInfo score = new ScoreApiInfo().id("00000000-0000-0000-0000-000000000001");
    when(library.score(any())).thenReturn(score);
    when(library.musicXml(score)).thenReturn(Optional.of(SCORE.getBytes(StandardCharsets.UTF_8)));
    GetPassageTool tool = new GetPassageTool(library);

    assertThatThrownBy(() -> tool.execute(null, Map.of("slug", "s", "fromMeasure", 1, "toMeasure", 9)))
      .isInstanceOf(CoachToolException.class).hasMessageContaining("At most 8");
    assertThatThrownBy(() -> tool.execute(null, Map.of("slug", "s", "fromMeasure", 5)))
      .isInstanceOf(CoachToolException.class).hasMessageContaining("3 measures");
    @SuppressWarnings("unchecked")
    Map<String, Object> data = (Map<String, Object>) tool.execute(null, Map.of("slug", "s"));
    assertThat((List<?>) data.get("measures")).hasSize(3); // 1 to 4, the score has 3
    assertThat(data).containsKey("legend");

    when(library.musicXml(score)).thenReturn(Optional.empty());
    assertThatThrownBy(() -> tool.execute(null, Map.of("slug", "s")))
      .isInstanceOf(CoachToolException.class).extracting("code").isEqualTo("NO_NOTATION");
  }
}
