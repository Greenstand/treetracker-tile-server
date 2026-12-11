const SQLCase2 = require("./SQLCase2");
const { literal, envelope } = require("../sqlValues");

class SQLCase2Timeline extends SQLCase2{
  

  static checkTimeline(timeline){
    if(!timeline.match(/^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/)){
      throw Error("Wrong timeline:" + timeline);
    }
  }

  addTimeline(timeline){
    SQLCase2Timeline.checkTimeline(timeline);
    this.timeline = timeline;
  }

  getFilter(){
    let result = "";
    if(this.timeline){
      const [, begin, end] = this.timeline.match(/(.*)_(.*)/);
      result += `
        AND trees.time_created > ${literal(begin)} AND trees.time_created < ${literal(end)}
      `;
    }
    return result;
  }

  setBounds(bounds){
    this.bounds = bounds;
  }

  getBoundingBoxQuery(){
    let result = "";
    if (this.bounds) {
      result += 'AND trees.estimated_geometric_location && ST_MakeEnvelope(' + envelope(this.bounds) + ', 4326) ';
    }
    return result;
  }

  getJoin(){
    return "";
  }

  // getQuery() comes from SQLCase2: the tree style of zoom 16 and higher
  // reads the columns of that query, and Config puts its text into the style.
}


module.exports = SQLCase2Timeline;
